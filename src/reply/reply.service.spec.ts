import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ReplyService } from './reply.service';
import { CreateReplyDto, DeleteReplyDto, UpdateReplyDto } from './dto/reply.dto';
import { ReplyStatus, ReviewStatus } from '../common/enums/review-status.enum';
import { ReviewException } from '../common/filters/http-exception.filter';
import { ActorContext } from '../security/context/actor-context.interface';

describe('ReplyService (BE-08 Seller Reply)', () => {
  const sellerActor: ActorContext = {
    userId: 'seller-1',
    roles: ['SELLER'],
    permissions: [],
    shopScope: ['shop-1'],
  };
  const otherSellerActor: ActorContext = {
    userId: 'seller-2',
    roles: ['SELLER'],
    permissions: [],
    shopScope: ['shop-2'],
  };
  const buyerActor: ActorContext = {
    userId: 'buyer-1',
    roles: ['BUYER'],
    permissions: [],
    shopScope: [],
  };
  const adminActor: ActorContext = {
    userId: 'admin-1',
    roles: ['SUPER_ADMIN'],
    permissions: [],
    shopScope: [],
  };

  let reviewModel: { findById: jest.Mock };
  let replyModel: { findOne: jest.Mock; create: jest.Mock; findOneAndUpdate: jest.Mock };
  let auditModel: { create: jest.Mock };
  let outboxModel: { create: jest.Mock };
  let tx: { withTransaction: jest.Mock };
  let service: ReplyService;

  beforeEach(() => {
    reviewModel = {
      findById: jest.fn().mockResolvedValue({
        _id: 'rev-1',
        product_id: 'prod-1',
        shop_id: 'shop-1',
        status: ReviewStatus.PUBLISHED,
      }),
    };
    replyModel = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      findOneAndUpdate: jest.fn(),
    };
    auditModel = { create: jest.fn().mockResolvedValue([]) };
    outboxModel = { create: jest.fn().mockResolvedValue([]) };
    tx = {
      withTransaction: jest.fn(async (fn: (session: null) => Promise<unknown>) => fn(null)),
    };

    service = new ReplyService(
      reviewModel as any,
      replyModel as any,
      auditModel as any,
      outboxModel as any,
      tx as any,
    );
  });

  describe('DTO validation', () => {
    it('rejects empty/whitespace and overly long content', () => {
      expect(validateSync(plainToInstance(CreateReplyDto, { content: '   ' })).length).toBeGreaterThan(0);
      expect(validateSync(plainToInstance(CreateReplyDto, { content: 'a'.repeat(2001) })).length).toBeGreaterThan(0);
      expect(validateSync(plainToInstance(UpdateReplyDto, { content: 'ok', version: 0 })).length).toBeGreaterThan(0);
      expect(validateSync(plainToInstance(DeleteReplyDto, { version: 0 })).length).toBeGreaterThan(0);
    });
  });

  describe('create', () => {
    it('creates a reply for valid seller owning the shop and emits audit + outbox', async () => {
      const now = new Date('2026-12-01T10:00:00Z');
      replyModel.create.mockResolvedValue([
        {
          _id: 'rep-1',
          review_id: 'rev-1',
          shop_id: 'shop-1',
          seller_user_id: 'seller-1',
          content: 'Cảm ơn bạn!',
          status: ReplyStatus.PUBLISHED,
          version: 1,
          created_at: now,
          updated_at: now,
        },
      ]);

      const res = await service.create('rev-1', { content: '  Cảm ơn bạn!  ' }, sellerActor, 'req-1');

      expect(res).toEqual({
        data: {
          review_id: 'rev-1',
          seller_reply: {
            content: 'Cảm ơn bạn!',
            version: 1,
            replied_at: now,
          },
        },
        meta: { request_id: 'req-1' },
      });
      expect(auditModel.create).toHaveBeenCalledTimes(1);
      expect(outboxModel.create).toHaveBeenCalledTimes(1);
      const outboxDoc = outboxModel.create.mock.calls[0][0][0];
      expect(outboxDoc.event_type).toBe('review.reply_updated');
      expect(outboxDoc.topic).toBe('rating.events.v1');
    });

    it('rejects duplicate active reply with REVIEW_REPLY_ALREADY_EXISTS', async () => {
      replyModel.findOne.mockResolvedValue({
        _id: 'rep-1',
        review_id: 'rev-1',
        status: ReplyStatus.PUBLISHED,
        version: 1,
      });

      await expect(service.create('rev-1', { content: 'Again' }, sellerActor, 'req-2')).rejects.toMatchObject({
        code: 'REVIEW_REPLY_ALREADY_EXISTS',
        httpStatus: 409,
      });
    });

    it('reactivates a soft-deleted reply with incremented version', async () => {
      const now = new Date('2026-12-02T10:00:00Z');
      replyModel.findOne.mockResolvedValue({
        _id: 'rep-1',
        review_id: 'rev-1',
        status: ReplyStatus.DELETED,
        version: 2,
      });
      replyModel.findOneAndUpdate.mockResolvedValue({
        _id: 'rep-1',
        review_id: 'rev-1',
        shop_id: 'shop-1',
        content: 'New reply',
        status: ReplyStatus.PUBLISHED,
        version: 3,
        updated_at: now,
      });

      const res = await service.create('rev-1', { content: 'New reply' }, sellerActor, 'req-3');
      expect((res as { data: { seller_reply: { version: number } } }).data.seller_reply.version).toBe(3);
    });

    it('rejects wrong shop ownership, non-seller role, and unauthenticated actor', async () => {
      await expect(service.create('rev-1', { content: 'Hi' }, otherSellerActor, 'req-4')).rejects.toMatchObject({
        code: 'REVIEW_FORBIDDEN',
        httpStatus: 403,
      });
      await expect(service.create('rev-1', { content: 'Hi' }, buyerActor, 'req-5')).rejects.toMatchObject({
        code: 'REVIEW_FORBIDDEN',
        httpStatus: 403,
      });
      await expect(service.create('rev-1', { content: 'Hi' }, null as any, 'req-6')).rejects.toMatchObject({
        code: 'REVIEW_UNAUTHENTICATED',
        httpStatus: 401,
      });
    });

    it('allows SUPER_ADMIN without shopScope and rejects missing review with 404', async () => {
      replyModel.create.mockResolvedValue([
        {
          _id: 'rep-adm',
          review_id: 'rev-1',
          shop_id: 'shop-1',
          content: 'Admin reply',
          status: ReplyStatus.PUBLISHED,
          version: 1,
          updated_at: new Date(),
        },
      ]);
      await expect(service.create('rev-1', { content: 'Admin reply' }, adminActor, 'req-7')).resolves.toBeDefined();

      reviewModel.findById.mockResolvedValue(null);
      await expect(service.create('missing', { content: 'Hi' }, sellerActor, 'req-8')).rejects.toMatchObject({
        code: 'REVIEW_NOT_FOUND',
        httpStatus: 404,
      });
    });
  });

  describe('update & remove', () => {
    it('updates reply and increments version', async () => {
      const now = new Date('2026-12-03T10:00:00Z');
      replyModel.findOne.mockResolvedValue({
        _id: 'rep-1',
        review_id: 'rev-1',
        status: ReplyStatus.PUBLISHED,
        version: 1,
      });
      replyModel.findOneAndUpdate.mockResolvedValue({
        _id: 'rep-1',
        review_id: 'rev-1',
        shop_id: 'shop-1',
        content: 'Updated reply',
        status: ReplyStatus.PUBLISHED,
        version: 2,
        updated_at: now,
      });

      const res = await service.update('rev-1', { content: 'Updated reply', version: 1 }, sellerActor, 'req-9');
      expect(res).toEqual({
        data: {
          review_id: 'rev-1',
          seller_reply: { content: 'Updated reply', version: 2, replied_at: now },
        },
        meta: { request_id: 'req-9' },
      });
    });

    it('rejects update/remove on missing reply or version mismatch', async () => {
      replyModel.findOne.mockResolvedValue(null);
      await expect(service.update('rev-1', { content: 'x', version: 1 }, sellerActor, 'req-10')).rejects.toMatchObject({
        code: 'REVIEW_REPLY_NOT_FOUND',
        httpStatus: 404,
      });
      await expect(service.remove('rev-1', { version: 1 }, sellerActor, 'req-11')).rejects.toMatchObject({
        code: 'REVIEW_REPLY_NOT_FOUND',
        httpStatus: 404,
      });

      replyModel.findOne.mockResolvedValue({
        _id: 'rep-1',
        review_id: 'rev-1',
        status: ReplyStatus.PUBLISHED,
        version: 3,
      });
      await expect(service.update('rev-1', { content: 'x', version: 2 }, sellerActor, 'req-12')).rejects.toBeInstanceOf(
        ReviewException,
      );
      await expect(service.remove('rev-1', { version: 2 }, sellerActor, 'req-13')).rejects.toMatchObject({
        code: 'REVIEW_VERSION_CONFLICT',
        httpStatus: 409,
      });
    });

    it('soft-deletes reply and returns seller_reply: null', async () => {
      replyModel.findOne.mockResolvedValue({
        _id: 'rep-1',
        review_id: 'rev-1',
        status: ReplyStatus.PUBLISHED,
        version: 1,
      });
      replyModel.findOneAndUpdate.mockResolvedValue({
        _id: 'rep-1',
        review_id: 'rev-1',
        shop_id: 'shop-1',
        status: ReplyStatus.DELETED,
        version: 2,
      });

      const res = await service.remove('rev-1', { version: 1 }, sellerActor, 'req-14');
      expect(res).toEqual({
        data: { review_id: 'rev-1', seller_reply: null },
        meta: { request_id: 'req-14' },
      });
      expect(auditModel.create).toHaveBeenCalledTimes(1);
      expect(outboxModel.create).toHaveBeenCalledTimes(1);
    });
  });
});
