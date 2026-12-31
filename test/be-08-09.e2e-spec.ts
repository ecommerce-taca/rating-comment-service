import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { RequestIdMiddleware } from '../src/common/middleware/request-id.middleware';
import { ReviewExceptionFilter } from '../src/common/filters/http-exception.filter';
import { Review, ReviewDocument } from '../src/review/schemas/review.schema';
import { ReviewMedia, ReviewMediaDocument } from '../src/review/schemas/review-media.schema';
import { SellerReply, SellerReplyDocument } from '../src/review/schemas/seller-reply.schema';
import { RatingAggregate, RatingAggregateDocument } from '../src/review/schemas/rating-aggregate.schema';
import { ReviewAudit } from '../src/review/schemas/review-audit.schema';
import { OutboxEvent } from '../src/outbox/schemas/outbox-event.schema';
import { MediaStatus, ReplyStatus, ReviewStatus } from '../src/common/enums/review-status.enum';
import { MEDIA_STORAGE_PORT, MediaStoragePort } from '../src/integration/media/media-storage.port';

const SHA256_OK = 'a'.repeat(64);
const SHA256_BAD = 'b'.repeat(64);

describe('BE-08 & BE-09 Integration (real MongoDB + full NestJS HTTP stack)', () => {
  let app: INestApplication;
  let reviewModel: Model<ReviewDocument>;
  let mediaModel: Model<ReviewMediaDocument>;
  let replyModel: Model<SellerReplyDocument>;
  let aggregateModel: Model<RatingAggregateDocument>;
  let auditModel: Model<ReviewAudit>;
  let outboxModel: Model<OutboxEvent>;
  let fakeStorageObjects: Map<string, { exists: boolean; content_type: string; size_bytes: number }>;

  beforeAll(async () => {
    fakeStorageObjects = new Map();
    const fakeStorage: MediaStoragePort = {
      async generateUploadUrl(reviewId, mediaId, contentType, ttlSeconds) {
        const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
        return {
          media_id: mediaId,
          object_key: `reviews/${reviewId}/media-${mediaId}.${ext}`,
          upload_url: `https://storage.test/upload/${mediaId}`,
          expires_at: new Date(Date.now() + ttlSeconds * 1000),
        };
      },
      async verifyObject(objectKey) {
        return fakeStorageObjects.get(objectKey) ?? { exists: false };
      },
      getPublicUrl(objectKey) {
        return `https://cdn.test/r/${objectKey}`;
      },
      async deleteObject(objectKey) {
        fakeStorageObjects.delete(objectKey);
      },
    };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MEDIA_STORAGE_PORT)
      .useValue(fakeStorage)
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: ['health/live', 'health/ready'] });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    app.useGlobalFilters(new ReviewExceptionFilter());
    app.use(RequestIdMiddleware);
    await app.init();

    reviewModel = app.get<Model<ReviewDocument>>(getModelToken(Review.name));
    mediaModel = app.get<Model<ReviewMediaDocument>>(getModelToken(ReviewMedia.name));
    replyModel = app.get<Model<SellerReplyDocument>>(getModelToken(SellerReply.name));
    aggregateModel = app.get<Model<RatingAggregateDocument>>(getModelToken(RatingAggregate.name));
    auditModel = app.get<Model<ReviewAudit>>(getModelToken(ReviewAudit.name));
    outboxModel = app.get<Model<OutboxEvent>>(getModelToken(OutboxEvent.name));
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  beforeEach(async () => {
    fakeStorageObjects.clear();
    await Promise.all([
      reviewModel.deleteMany({}),
      mediaModel.deleteMany({}),
      replyModel.deleteMany({}),
      aggregateModel.deleteMany({}),
      auditModel.deleteMany({}),
      outboxModel.deleteMany({}),
    ]);

    // Seed reviews for BE-09 and BE-08
    await reviewModel.create([
      {
        _id: 'rev-1',
        product_id: 'prod-1',
        shop_id: 'shop-1',
        order_id: 'ord-1',
        sku_id: 'sku-1',
        buyer_user_id: 'buyer-1',
        buyer_display_name: 'Buyer One',
        rating: 3,
        comment: 'Average with photo',
        is_verified_purchase: true,
        status: ReviewStatus.PUBLISHED,
        version: 1,
        media_ids: ['med-ready-1'],
        created_at: new Date('2026-10-03T00:00:00Z'),
      },
      {
        _id: 'rev-2',
        product_id: 'prod-1',
        shop_id: 'shop-1',
        order_id: 'ord-2',
        sku_id: 'sku-1',
        buyer_user_id: 'buyer-2',
        buyer_display_name: 'Buyer Two',
        rating: 5,
        comment: 'Great no photo',
        is_verified_purchase: true,
        status: ReviewStatus.PUBLISHED,
        version: 1,
        media_ids: [],
        created_at: new Date('2026-10-01T00:00:00Z'),
      },
      {
        _id: 'rev-3',
        product_id: 'prod-1',
        shop_id: 'shop-1',
        order_id: 'ord-3',
        sku_id: 'sku-1',
        buyer_user_id: 'buyer-1',
        buyer_display_name: 'Buyer One',
        rating: 5,
        comment: 'Top with scanning media only',
        is_verified_purchase: true,
        status: ReviewStatus.PUBLISHED,
        version: 1,
        media_ids: [],
        created_at: new Date('2026-10-02T00:00:00Z'),
      },
      {
        _id: 'rev-4',
        product_id: 'prod-1',
        shop_id: 'shop-1',
        order_id: 'ord-4',
        sku_id: 'sku-1',
        buyer_user_id: 'buyer-3',
        buyer_display_name: 'Buyer Three',
        rating: 4,
        comment: 'Good with photo',
        is_verified_purchase: true,
        status: ReviewStatus.PUBLISHED,
        version: 1,
        media_ids: ['med-ready-2'],
        created_at: new Date('2026-09-29T00:00:00Z'),
      },
      {
        _id: 'rev-deleted',
        product_id: 'prod-1',
        shop_id: 'shop-1',
        order_id: 'ord-5',
        sku_id: 'sku-1',
        buyer_user_id: 'buyer-1',
        buyer_display_name: 'Buyer One',
        rating: 1,
        comment: 'Deleted review',
        is_verified_purchase: true,
        status: ReviewStatus.DELETED,
        version: 2,
        media_ids: [],
        created_at: new Date('2026-10-04T00:00:00Z'),
        deleted_at: new Date('2026-10-05T00:00:00Z'),
      },
    ]);

    await mediaModel.create([
      {
        _id: 'med-ready-1',
        review_id: 'rev-1',
        object_key: 'reviews/rev-1/media-med-ready-1.webp',
        content_type: 'image/webp',
        size_bytes: 1200,
        sort_order: 0,
        status: MediaStatus.READY,
      },
      {
        _id: 'med-ready-2',
        review_id: 'rev-4',
        object_key: 'reviews/rev-4/media-med-ready-2.jpg',
        content_type: 'image/jpeg',
        size_bytes: 2400,
        sort_order: 0,
        status: MediaStatus.READY,
      },
      {
        _id: 'med-scanning-3',
        review_id: 'rev-3',
        object_key: 'reviews/rev-3/media-med-scanning-3.png',
        content_type: 'image/png',
        size_bytes: 500,
        sort_order: 0,
        status: MediaStatus.SCANNING,
      },
    ]);

    await aggregateModel.create({
      _id: 'prod-1',
      avg: 4.25,
      count: 4,
      distribution: { '1': 0, '2': 0, '3': 1, '4': 1, '5': 2 },
      updated_at: new Date('2026-10-03T00:00:00Z'),
      source_version: 1,
    });
  });

  describe('BE-09: GET /api/v1/products/:productId/reviews', () => {
    it('returns media[] even when with_media is omitted, excludes SCANNING media, and defaults to newest', async () => {
      const res = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/products/prod-1/reviews')
        .expect(200);

      const reviews = res.body.data.reviews;
      expect(reviews.map((r: { review_id: string }) => r.review_id)).toEqual([
        'rev-1',
        'rev-3',
        'rev-2',
        'rev-4',
      ]);
      expect(res.body.meta.total).toBe(4);
      expect(res.body.meta.total_pages).toBe(1);
      expect(reviews[0].media).toHaveLength(1);
      expect(reviews[0].media[0].media_id).toBe('med-ready-1');
      // rev-3 only has SCANNING media -> must be []
      expect(reviews[1].media).toEqual([]);
      // rev-2 has no media -> []
      expect(reviews[2].media).toEqual([]);
      expect(reviews[3].media).toHaveLength(1);
      expect(reviews[3].media[0].media_id).toBe('med-ready-2');
    });

    it('filters only reviews with READY media when with_media=true and keeps total & pagination consistent', async () => {
      const page1 = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/products/prod-1/reviews?with_media=true&sort=rating_desc&page=1&size=1')
        .expect(200);

      expect(page1.body.meta.total).toBe(2);
      expect(page1.body.meta.total_pages).toBe(2);
      expect(page1.body.data.reviews).toHaveLength(1);
      expect(page1.body.data.reviews[0].review_id).toBe('rev-4'); // rating 4 > rating 3

      const page2 = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/products/prod-1/reviews?with_media=true&sort=rating_desc&page=2&size=1')
        .expect(200);

      expect(page2.body.meta.total).toBe(2);
      expect(page2.body.data.reviews[0].review_id).toBe('rev-1'); // rating 3
    });

    it('treats with_media=false properly (does NOT coerce string "false" to true)', async () => {
      const res = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/products/prod-1/reviews?with_media=false')
        .expect(200);

      expect(res.body.meta.total).toBe(4);
    });

    it('sorts by rating_desc correctly and newest when sort=newest', async () => {
      const desc = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/products/prod-1/reviews?sort=rating_desc')
        .expect(200);

      expect(desc.body.data.reviews.map((r: { review_id: string }) => r.review_id)).toEqual([
        'rev-3', // rating 5, Oct 2
        'rev-2', // rating 5, Oct 1
        'rev-4', // rating 4, Sep 29
        'rev-1', // rating 3, Oct 3
      ]);

      const newestWithRating = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/products/prod-1/reviews?rating=5&sort=newest')
        .expect(200);

      expect(newestWithRating.body.data.reviews.map((r: { review_id: string }) => r.review_id)).toEqual([
        'rev-3',
        'rev-2',
      ]);
    });

    it('returns empty list for non-existent product', async () => {
      const res = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/products/no-such-product/reviews')
        .expect(200);

      expect(res.body.data.reviews).toEqual([]);
      expect(res.body.data.aggregate.count).toBe(0);
      expect(res.body.meta.total).toBe(0);
    });
  });

  describe('BE-08: GET /api/v1/users/me/reviews', () => {
    it('rejects unauthenticated requests with 401', async () => {
      const res = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/users/me/reviews')
        .expect(401);

      expect(res.body.error.code).toBe('REVIEW_UNAUTHENTICATED');
    });

    it('returns only the authenticated buyer non-deleted reviews and rejects spoofed user_id query', async () => {
      const res = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/users/me/reviews?sort=rating_desc&page=1&size=10')
        .set('x-user-id', 'buyer-1')
        .set('x-user-roles', 'BUYER')
        .expect(200);

      expect(res.body.meta.total).toBe(2);
      expect(res.body.data.reviews.map((r: { review_id: string }) => r.review_id)).toEqual([
        'rev-3',
        'rev-1',
      ]);
      expect(res.body.data.reviews[1].order_id).toBe('ord-1');
      expect(res.body.data.reviews[1].version).toBe(1);
      expect(res.body.data.reviews[1].media).toHaveLength(1);

      // Unknown query param like user_id rejected by forbidNonWhitelisted
      await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/users/me/reviews?user_id=buyer-2')
        .set('x-user-id', 'buyer-1')
        .set('x-user-roles', 'BUYER')
        .expect(400);
    });

    it('returns empty list for a buyer with no reviews', async () => {
      const res = await request(app.getHttpAdapter().getInstance())
        .get('/api/v1/users/me/reviews')
        .set('x-user-id', 'buyer-empty')
        .set('x-user-roles', 'BUYER')
        .expect(200);

      expect(res.body.data.reviews).toEqual([]);
      expect(res.body.meta.total).toBe(0);
    });
  });

  describe('BE-08: Seller Reply endpoints', () => {
    it('supports create -> visible in product list -> duplicate 409 -> update -> delete lifecycle without changing aggregate', async () => {
      const server = app.getHttpAdapter().getInstance();

      // Create
      const created = await request(server)
        .post('/api/v1/seller/reviews/rev-1/reply')
        .set('x-user-id', 'seller-1')
        .set('x-user-roles', 'SELLER')
        .set('x-user-shop-scope', 'shop-1')
        .send({ content: 'Cảm ơn bạn đã ủng hộ!' })
        .expect(201);

      expect(created.body.data.seller_reply.version).toBe(1);

      // Visible in GET /products/:id/reviews
      const listRes = await request(server)
        .get('/api/v1/products/prod-1/reviews')
        .expect(200);
      const rev1 = listRes.body.data.reviews.find((r: { review_id: string }) => r.review_id === 'rev-1');
      expect(rev1.seller_reply.content).toBe('Cảm ơn bạn đã ủng hộ!');

      // Duplicate -> 409
      const dup = await request(server)
        .post('/api/v1/seller/reviews/rev-1/reply')
        .set('x-user-id', 'seller-1')
        .set('x-user-roles', 'SELLER')
        .set('x-user-shop-scope', 'shop-1')
        .send({ content: 'Second reply' })
        .expect(409);
      expect(dup.body.error.code).toBe('REVIEW_REPLY_ALREADY_EXISTS');

      // Wrong shop -> 403
      await request(server)
        .patch('/api/v1/seller/reviews/rev-1/reply')
        .set('x-user-id', 'seller-2')
        .set('x-user-roles', 'SELLER')
        .set('x-user-shop-scope', 'shop-2')
        .send({ content: 'Hack', version: 1 })
        .expect(403);

      // Wrong role -> 403
      await request(server)
        .post('/api/v1/seller/reviews/rev-2/reply')
        .set('x-user-id', 'buyer-1')
        .set('x-user-roles', 'BUYER')
        .send({ content: 'Not seller' })
        .expect(403);

      // Update -> version 2
      const updated = await request(server)
        .patch('/api/v1/seller/reviews/rev-1/reply')
        .set('x-user-id', 'seller-1')
        .set('x-user-roles', 'SELLER')
        .set('x-user-shop-scope', 'shop-1')
        .send({ content: 'Cập nhật phản hồi!', version: 1 })
        .expect(200);
      expect(updated.body.data.seller_reply.version).toBe(2);

      // Stale version -> 409
      await request(server)
        .delete('/api/v1/seller/reviews/rev-1/reply')
        .set('x-user-id', 'seller-1')
        .set('x-user-roles', 'SELLER')
        .set('x-user-shop-scope', 'shop-1')
        .send({ version: 1 })
        .expect(409);

      // Delete -> seller_reply: null
      const deleted = await request(server)
        .delete('/api/v1/seller/reviews/rev-1/reply')
        .set('x-user-id', 'seller-1')
        .set('x-user-roles', 'SELLER')
        .set('x-user-shop-scope', 'shop-1')
        .send({ version: 2 })
        .expect(200);
      expect(deleted.body.data.seller_reply).toBeNull();

      // Re-create after soft-delete works cleanly with unique index (delete bumped version to 3, recreate bumps to 4)
      const recreated = await request(server)
        .post('/api/v1/seller/reviews/rev-1/reply')
        .set('x-user-id', 'seller-1')
        .set('x-user-roles', 'SELLER')
        .set('x-user-shop-scope', 'shop-1')
        .send({ content: 'Phản hồi mới' })
        .expect(201);
      expect(recreated.body.data.seller_reply.version).toBe(4);

      // Aggregate untouched
      const agg = await aggregateModel.findById('prod-1').lean();
      expect(agg?.avg).toBe(4.25);
      expect(agg?.count).toBe(4);
    });
  });

  describe('BE-08: Review Media endpoints', () => {
    it('completes upload-url -> complete lifecycle and enforces ownership & cross-review protection', async () => {
      const server = app.getHttpAdapter().getInstance();

      // Wrong owner -> 403
      await request(server)
        .post('/api/v1/reviews/rev-2/media/upload-url')
        .set('x-user-id', 'buyer-1')
        .set('x-user-roles', 'BUYER')
        .send({ content_type: 'image/webp', size_bytes: 1024, sha256: SHA256_OK })
        .expect(403);

      // Invalid content_type -> 400
      await request(server)
        .post('/api/v1/reviews/rev-1/media/upload-url')
        .set('x-user-id', 'buyer-1')
        .set('x-user-roles', 'BUYER')
        .send({ content_type: 'text/plain', size_bytes: 1024 })
        .expect(400);

      // Valid upload-url -> 201
      const uploadRes = await request(server)
        .post('/api/v1/reviews/rev-1/media/upload-url')
        .set('x-user-id', 'buyer-1')
        .set('x-user-roles', 'BUYER')
        .send({ content_type: 'image/png', size_bytes: 2048, sha256: SHA256_OK })
        .expect(201);

      const { media_id, object_key } = uploadRes.body.data;
      expect(uploadRes.body.data.status).toBe(MediaStatus.UPLOADING);

      // Simulate object uploaded to storage
      fakeStorageObjects.set(object_key, {
        exists: true,
        content_type: 'image/png',
        size_bytes: 2048,
      });

      // Wrong sha256 -> 400
      await request(server)
        .post('/api/v1/reviews/rev-1/media/complete')
        .set('x-user-id', 'buyer-1')
        .set('x-user-roles', 'BUYER')
        .send({ media_id, object_key, sha256: SHA256_BAD })
        .expect(400);

      // Cross-review media_id -> 400
      await request(server)
        .post('/api/v1/reviews/rev-3/media/complete')
        .set('x-user-id', 'buyer-1')
        .set('x-user-roles', 'BUYER')
        .send({ media_id, object_key, sha256: SHA256_OK })
        .expect(400);

      // Valid complete -> 200 READY
      const completeRes = await request(server)
        .post('/api/v1/reviews/rev-1/media/complete')
        .set('x-user-id', 'buyer-1')
        .set('x-user-roles', 'BUYER')
        .send({ media_id, object_key, sha256: SHA256_OK })
        .expect(200);

      expect(completeRes.body.data.status).toBe(MediaStatus.READY);
      expect(completeRes.body.data.url).toContain(object_key);

      // Now rev-1 returns 2 media items in GET /products/prod-1/reviews even without with_media
      const listRes = await request(server)
        .get('/api/v1/products/prod-1/reviews')
        .expect(200);
      const rev1 = listRes.body.data.reviews.find((r: { review_id: string }) => r.review_id === 'rev-1');
      expect(rev1.media).toHaveLength(2);
    });
  });
});
