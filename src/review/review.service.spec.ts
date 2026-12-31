import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ReviewService } from './review.service';
import { ListReviewsQueryDto } from './dto/list-reviews-query.dto';
import { MediaStatus, ReplyStatus, ReviewStatus } from '../common/enums/review-status.enum';
import { ReviewException } from '../common/filters/http-exception.filter';

function createQueryChain<T>(resolved: T) {
  const chain: Record<string, jest.Mock> = {};
  chain.sort = jest.fn().mockReturnValue(chain);
  chain.skip = jest.fn().mockReturnValue(chain);
  chain.limit = jest.fn().mockReturnValue(chain);
  chain.lean = jest.fn().mockResolvedValue(resolved);
  return chain;
}

describe('ReviewService — BE-09 Product Reviews & BE-08 Buyer My Reviews', () => {
  let reviewModel: Record<string, jest.Mock>;
  let mediaModel: { find: jest.Mock; collection: { name: string } };
  let replyModel: { find: jest.Mock };
  let aggregateModel: { findById: jest.Mock };
  let service: ReviewService;

  beforeEach(() => {
    reviewModel = {
      find: jest.fn(),
      countDocuments: jest.fn(),
      aggregate: jest.fn(),
      findById: jest.fn(),
    };
    mediaModel = {
      find: jest.fn().mockReturnValue(createQueryChain([])),
      collection: { name: 'review_media' },
    };
    replyModel = {
      find: jest.fn().mockReturnValue(createQueryChain([])),
    };
    aggregateModel = {
      findById: jest.fn().mockReturnValue(createQueryChain(null)),
    };

    service = new ReviewService(
      reviewModel as any,
      mediaModel as any,
      aggregateModel as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      replyModel as any,
    );
  });

  describe('ListReviewsQueryDto transformation & validation', () => {
    it('parses with_media=false as boolean false (not coerced to true)', () => {
      const dto = plainToInstance(
        ListReviewsQueryDto,
        { with_media: 'false' },
        { enableImplicitConversion: true },
      );
      expect(dto.with_media).toBe(false);
      expect(validateSync(dto)).toHaveLength(0);
    });

    it('parses with_media=true as boolean true', () => {
      const dto = plainToInstance(
        ListReviewsQueryDto,
        { with_media: 'true' },
        { enableImplicitConversion: true },
      );
      expect(dto.with_media).toBe(true);
      expect(validateSync(dto)).toHaveLength(0);
    });

    it('keeps with_media undefined when omitted', () => {
      const dto = plainToInstance(
        ListReviewsQueryDto,
        {},
        { enableImplicitConversion: true },
      );
      expect(dto.with_media).toBeUndefined();
      expect(dto.sort).toBe('newest');
      expect(dto.page).toBe(1);
      expect(dto.size).toBe(20);
      expect(validateSync(dto)).toHaveLength(0);
    });

    it('rejects invalid with_media and unsupported sort values', () => {
      const invalidBool = plainToInstance(
        ListReviewsQueryDto,
        { with_media: 'yes' },
        { enableImplicitConversion: true },
      );
      expect(validateSync(invalidBool).length).toBeGreaterThan(0);

      const invalidSort = plainToInstance(
        ListReviewsQueryDto,
        { sort: 'oldest' },
        { enableImplicitConversion: true },
      );
      expect(validateSync(invalidSort).length).toBeGreaterThan(0);
    });
  });

  describe('list (GET /products/:productId/reviews)', () => {
    it('sorts by rating desc when sort=rating_desc even without rating filter', async () => {
      const chain = createQueryChain([]);
      reviewModel.find.mockReturnValue(chain);
      reviewModel.countDocuments.mockResolvedValue(0);

      await service.list(
        'prod-1',
        { page: 1, size: 10, sort: 'rating_desc' },
        'req-1',
      );

      expect(chain.sort).toHaveBeenCalledWith({ rating: -1, created_at: -1 });
      expect(reviewModel.find).toHaveBeenCalledWith({
        product_id: 'prod-1',
        status: ReviewStatus.PUBLISHED,
      });
    });

    it('sorts by newest when sort=newest even when rating filter is provided', async () => {
      const chain = createQueryChain([]);
      reviewModel.find.mockReturnValue(chain);
      reviewModel.countDocuments.mockResolvedValue(0);

      await service.list(
        'prod-1',
        { page: 1, size: 10, sort: 'newest', rating: 4 },
        'req-2',
      );

      expect(chain.sort).toHaveBeenCalledWith({ created_at: -1 });
      expect(reviewModel.find).toHaveBeenCalledWith({
        product_id: 'prod-1',
        status: ReviewStatus.PUBLISHED,
        rating: 4,
      });
    });

    it('returns media[] for reviews with READY media even when with_media is omitted, and [] for others', async () => {
      const reviews = [
        {
          _id: 'r-1',
          product_id: 'prod-1',
          sku_id: 'sku-1',
          buyer_user_id: 'buyer-12345',
          buyer_display_name: 'Nguyen A',
          rating: 5,
          comment: 'Great',
          is_verified_purchase: true,
          created_at: new Date('2026-10-01T00:00:00Z'),
          edited_at: null,
        },
        {
          _id: 'r-2',
          product_id: 'prod-1',
          sku_id: 'sku-1',
          buyer_user_id: 'buyer-67890',
          buyer_display_name: 'Tran B',
          rating: 4,
          comment: 'Good',
          is_verified_purchase: true,
          created_at: new Date('2026-09-30T00:00:00Z'),
          edited_at: null,
        },
      ];
      reviewModel.find.mockReturnValue(createQueryChain(reviews));
      reviewModel.countDocuments.mockResolvedValue(2);
      mediaModel.find.mockReturnValue(
        createQueryChain([
          {
            _id: 'm-1',
            review_id: 'r-1',
            object_key: 'reviews/r-1/media-m-1.webp',
            status: MediaStatus.READY,
            sort_order: 0,
          },
        ]),
      );
      replyModel.find.mockReturnValue(
        createQueryChain([
          {
            _id: 'rep-1',
            review_id: 'r-1',
            content: 'Thank you!',
            version: 2,
            status: ReplyStatus.PUBLISHED,
            updated_at: new Date('2026-10-02T00:00:00Z'),
          },
        ]),
      );

      const res = (await service.list(
        'prod-1',
        { page: 1, size: 20, sort: 'newest' },
        'req-3',
      )) as { data: { reviews: Array<{ review_id: string; media: unknown[]; seller_reply: unknown }> } };

      expect(res.data.reviews[0].media).toEqual([
        {
          media_id: 'm-1',
          url: expect.stringContaining('reviews/r-1/media-m-1.webp'),
          type: 'IMAGE',
          status: MediaStatus.READY,
        },
      ]);
      expect(res.data.reviews[0].seller_reply).toEqual({
        content: 'Thank you!',
        version: 2,
        replied_at: new Date('2026-10-02T00:00:00Z'),
      });
      expect(res.data.reviews[1].media).toEqual([]);
      expect(res.data.reviews[1].seller_reply).toBeNull();
    });

    it('filters using $lookup aggregation when with_media=true and keeps total consistent', async () => {
      const reviewWithMedia = {
        _id: 'r-media',
        product_id: 'prod-1',
        sku_id: 'sku-1',
        buyer_user_id: 'buyer-1',
        buyer_display_name: 'Buyer One',
        rating: 5,
        comment: 'Photo review',
        is_verified_purchase: true,
        created_at: new Date('2026-10-05T00:00:00Z'),
        edited_at: null,
      };
      reviewModel.aggregate.mockResolvedValue([
        { items: [reviewWithMedia], total: [{ count: 3 }] },
      ]);
      mediaModel.find.mockReturnValue(
        createQueryChain([
          {
            _id: 'm-1',
            review_id: 'r-media',
            object_key: 'reviews/r-media/media-m-1.jpg',
            status: MediaStatus.READY,
            sort_order: 0,
          },
        ]),
      );

      const res = (await service.list(
        'prod-1',
        { page: 2, size: 1, sort: 'rating_desc', with_media: true },
        'req-4',
      )) as { data: { reviews: Array<{ review_id: string; media: unknown[] }> }; meta: { total: number; total_pages: number; page: number; size: number } };

      expect(reviewModel.find).not.toHaveBeenCalled();
      expect(reviewModel.aggregate).toHaveBeenCalledTimes(1);
      const pipeline = reviewModel.aggregate.mock.calls[0][0];
      expect(pipeline[0]).toEqual({
        $match: { product_id: 'prod-1', status: ReviewStatus.PUBLISHED },
      });
      expect(pipeline[1].$lookup.from).toBe('review_media');
      expect(pipeline[3].$facet.items[0]).toEqual({ $sort: { rating: -1, created_at: -1 } });
      expect(pipeline[3].$facet.items[1]).toEqual({ $skip: 1 });
      expect(pipeline[3].$facet.items[2]).toEqual({ $limit: 1 });
      expect(res.data.reviews).toHaveLength(1);
      expect(res.data.reviews[0].media).toHaveLength(1);
      expect(res.meta).toEqual({
        request_id: 'req-4',
        page: 2,
        size: 1,
        total: 3,
        total_pages: 3,
      });
    });

    it('returns empty reviews and zero aggregate for non-existent product', async () => {
      reviewModel.find.mockReturnValue(createQueryChain([]));
      reviewModel.countDocuments.mockResolvedValue(0);

      const res = (await service.list(
        'non-existent',
        { page: 1, size: 20, sort: 'newest' },
        'req-5',
      )) as { data: { aggregate: { avg: number; count: number }; reviews: unknown[] }; meta: { total: number; total_pages: number } };

      expect(res.data.reviews).toEqual([]);
      expect(res.data.aggregate.avg).toBe(0);
      expect(res.data.aggregate.count).toBe(0);
      expect(res.meta.total).toBe(0);
      expect(res.meta.total_pages).toBe(0);
    });
  });

  describe('listMyReviews (GET /users/me/reviews)', () => {
    it('throws REVIEW_UNAUTHENTICATED when actor is missing', async () => {
      await expect(
        service.listMyReviews(null as any, { page: 1, size: 20, sort: 'newest' }, 'req-u1'),
      ).rejects.toThrow(ReviewException);
      try {
        await service.listMyReviews({ userId: '', roles: [], permissions: [], shopScope: [] }, { page: 1, size: 20, sort: 'newest' }, 'req-u1');
      } catch (err) {
        expect((err as ReviewException).code).toBe('REVIEW_UNAUTHENTICATED');
      }
    });

    it('scopes query strictly to actor.userId and excludes DELETED reviews', async () => {
      const myReviews = [
        {
          _id: 'r-me-1',
          order_id: 'ord-1',
          product_id: 'prod-1',
          sku_id: 'sku-1',
          variant_label: 'Black',
          buyer_user_id: 'buyer-me',
          rating: 5,
          comment: 'Love it',
          status: ReviewStatus.PUBLISHED,
          version: 2,
          is_verified_purchase: true,
          created_at: new Date('2026-11-01T00:00:00Z'),
          edited_at: new Date('2026-11-02T00:00:00Z'),
        },
      ];
      const chain = createQueryChain(myReviews);
      reviewModel.find.mockReturnValue(chain);
      reviewModel.countDocuments.mockResolvedValue(1);

      const res = (await service.listMyReviews(
        { userId: 'buyer-me', roles: ['BUYER'], permissions: [], shopScope: [] },
        { page: 1, size: 10, sort: 'rating_desc', buyer_user_id: 'other-user' } as any,
        'req-u2',
      )) as { data: { reviews: Array<Record<string, unknown>> }; meta: Record<string, unknown> };

      expect(reviewModel.find).toHaveBeenCalledWith({
        buyer_user_id: 'buyer-me',
        status: { $ne: ReviewStatus.DELETED },
      });
      expect(chain.sort).toHaveBeenCalledWith({ rating: -1, created_at: -1 });
      expect(res.data.reviews[0]).toMatchObject({
        review_id: 'r-me-1',
        order_id: 'ord-1',
        product_id: 'prod-1',
        sku_id: 'sku-1',
        version: 2,
        status: ReviewStatus.PUBLISHED,
        media: [],
        seller_reply: null,
      });
      expect(res.meta).toEqual({
        request_id: 'req-u2',
        page: 1,
        size: 10,
        total: 1,
        total_pages: 1,
      });
    });

    it('returns empty list when user has no reviews', async () => {
      reviewModel.find.mockReturnValue(createQueryChain([]));
      reviewModel.countDocuments.mockResolvedValue(0);

      const res = (await service.listMyReviews(
        { userId: 'new-buyer', roles: ['BUYER'], permissions: [], shopScope: [] },
        { page: 1, size: 20, sort: 'newest' },
        'req-u3',
      )) as { data: { reviews: unknown[] }; meta: { total: number; total_pages: number } };

      expect(res.data.reviews).toEqual([]);
      expect(res.meta.total).toBe(0);
      expect(res.meta.total_pages).toBe(0);
    });
  });
});
