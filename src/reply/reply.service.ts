import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model } from 'mongoose';
import { Review, ReviewDocument } from '../review/schemas/review.schema';
import { SellerReply, SellerReplyDocument } from '../review/schemas/seller-reply.schema';
import { ReviewAudit } from '../review/schemas/review-audit.schema';
import { OutboxEvent } from '../outbox/schemas/outbox-event.schema';
import { CreateReplyDto, DeleteReplyDto, UpdateReplyDto } from './dto/reply.dto';
import { ActorContext } from '../security/context/actor-context.interface';
import { ReviewException } from '../common/filters/http-exception.filter';
import { ReplyStatus, ReviewStatus } from '../common/enums/review-status.enum';
import { REVIEW_LIMITS } from '../common/constants/review.constants';
import { generateId } from '../common/utils/uuid.util';
import { DatabaseTransactionService } from '../database/database.module';

@Injectable()
export class ReplyService {
  constructor(
    @InjectModel(Review.name) private readonly reviewModel: Model<ReviewDocument>,
    @InjectModel(SellerReply.name) private readonly replyModel: Model<SellerReplyDocument>,
    @InjectModel(ReviewAudit.name) private readonly auditModel: Model<ReviewAudit>,
    @InjectModel(OutboxEvent.name) private readonly outboxModel: Model<OutboxEvent>,
    private readonly tx: DatabaseTransactionService,
  ) {}

  async create(
    reviewId: string,
    dto: CreateReplyDto,
    actor: ActorContext,
    requestId: string,
  ): Promise<object> {
    const content = this.validateContent(dto.content);
    const review = await this.loadReviewAndAuthorize(reviewId, actor);

    const existing = await this.replyModel.findOne({ review_id: reviewId });
    if (existing && existing.status === ReplyStatus.PUBLISHED) {
      throw new ReviewException(
        'REVIEW_REPLY_ALREADY_EXISTS',
        'A reply already exists for this review. Use PATCH to update it.',
      );
    }

    const saved = await this.tx.withTransaction(async (session) => {
      const opts = session ? { session } : undefined;
      let reply: SellerReplyDocument;

      if (existing && existing.status === ReplyStatus.DELETED) {
        const reactivated = await this.replyModel.findOneAndUpdate(
          { _id: existing._id, status: ReplyStatus.DELETED, version: existing.version },
          {
            $set: {
              content,
              seller_user_id: actor.userId,
              shop_id: review.shop_id,
              status: ReplyStatus.PUBLISHED,
              deleted_at: null,
            },
            $inc: { version: 1 },
          },
          { new: true, ...(session ? { session } : {}) },
        );
        if (!reactivated) {
          throw new ReviewException('REVIEW_VERSION_CONFLICT', 'Concurrent reply modification detected.');
        }
        reply = reactivated;
      } else {
        const [created] = await this.replyModel.create(
          [
            {
              _id: generateId(),
              review_id: reviewId,
              shop_id: review.shop_id,
              seller_user_id: actor.userId,
              content,
              status: ReplyStatus.PUBLISHED,
              version: 1,
              deleted_at: null,
            },
          ],
          opts,
        );
        reply = created;
      }

      await this.writeAuditAndOutbox(
        actor.userId,
        'reply.created',
        reply,
        review.product_id,
        requestId,
        session,
      );

      return reply;
    });

    return {
      data: {
        review_id: reviewId,
        seller_reply: {
          content: saved.content,
          version: saved.version,
          replied_at: saved.updated_at ?? saved.created_at,
        },
      },
      meta: { request_id: requestId },
    };
  }

  async update(
    reviewId: string,
    dto: UpdateReplyDto,
    actor: ActorContext,
    requestId: string,
  ): Promise<object> {
    const content = this.validateContent(dto.content);
    const review = await this.loadReviewAndAuthorize(reviewId, actor);

    const existing = await this.replyModel.findOne({ review_id: reviewId });
    if (!existing || existing.status !== ReplyStatus.PUBLISHED) {
      throw new ReviewException('REVIEW_REPLY_NOT_FOUND', 'Reply not found for this review.');
    }

    if (existing.version !== dto.version) {
      throw new ReviewException(
        'REVIEW_VERSION_CONFLICT',
        `Version conflict: expected ${existing.version}, got ${dto.version}.`,
      );
    }

    const updated = await this.tx.withTransaction(async (session) => {
      const reply = await this.replyModel.findOneAndUpdate(
        { _id: existing._id, version: dto.version, status: ReplyStatus.PUBLISHED },
        {
          $set: {
            content,
            seller_user_id: actor.userId,
          },
          $inc: { version: 1 },
        },
        { new: true, ...(session ? { session } : {}) },
      );

      if (!reply) {
        throw new ReviewException('REVIEW_VERSION_CONFLICT', 'Concurrent reply modification detected.');
      }

      await this.writeAuditAndOutbox(
        actor.userId,
        'reply.updated',
        reply,
        review.product_id,
        requestId,
        session,
      );

      return reply;
    });

    return {
      data: {
        review_id: reviewId,
        seller_reply: {
          content: updated.content,
          version: updated.version,
          replied_at: updated.updated_at ?? updated.created_at,
        },
      },
      meta: { request_id: requestId },
    };
  }

  async remove(
    reviewId: string,
    dto: DeleteReplyDto,
    actor: ActorContext,
    requestId: string,
  ): Promise<object> {
    const review = await this.loadReviewAndAuthorize(reviewId, actor);

    const existing = await this.replyModel.findOne({ review_id: reviewId });
    if (!existing || existing.status !== ReplyStatus.PUBLISHED) {
      throw new ReviewException('REVIEW_REPLY_NOT_FOUND', 'Reply not found for this review.');
    }

    if (existing.version !== dto.version) {
      throw new ReviewException(
        'REVIEW_VERSION_CONFLICT',
        `Version conflict: expected ${existing.version}, got ${dto.version}.`,
      );
    }

    await this.tx.withTransaction(async (session) => {
      const deleted = await this.replyModel.findOneAndUpdate(
        { _id: existing._id, version: dto.version, status: ReplyStatus.PUBLISHED },
        {
          $set: {
            status: ReplyStatus.DELETED,
            deleted_at: new Date(),
          },
          $inc: { version: 1 },
        },
        { new: true, ...(session ? { session } : {}) },
      );

      if (!deleted) {
        throw new ReviewException('REVIEW_VERSION_CONFLICT', 'Concurrent reply modification detected.');
      }

      await this.writeAuditAndOutbox(
        actor.userId,
        'reply.deleted',
        deleted,
        review.product_id,
        requestId,
        session,
      );
    });

    return {
      data: {
        review_id: reviewId,
        seller_reply: null,
      },
      meta: { request_id: requestId },
    };
  }

  private validateContent(rawContent: string): string {
    const content = typeof rawContent === 'string' ? rawContent.trim() : '';
    if (!content) {
      throw new ReviewException('REVIEW_INVALID_INPUT', 'Reply content must not be empty.');
    }
    if (content.length > REVIEW_LIMITS.replyMaxLength) {
      throw new ReviewException(
        'REVIEW_INVALID_INPUT',
        `Reply content must not exceed ${REVIEW_LIMITS.replyMaxLength} characters.`,
      );
    }
    return content;
  }

  private async loadReviewAndAuthorize(reviewId: string, actor: ActorContext): Promise<ReviewDocument> {
    if (!actor || !actor.userId) {
      throw new ReviewException('REVIEW_UNAUTHENTICATED', 'Authentication required.');
    }

    const roles = Array.isArray(actor.roles) ? actor.roles : [];
    const hasSellerRole =
      roles.includes('SELLER') ||
      roles.includes('SELLER_STAFF') ||
      roles.includes('SUPER_ADMIN');
    if (!hasSellerRole) {
      throw new ReviewException(
        'REVIEW_FORBIDDEN',
        'Actor does not possess seller role required for replies.',
      );
    }

    const review = await this.reviewModel.findById(reviewId);
    if (!review || review.status === ReviewStatus.DELETED) {
      throw new ReviewException('REVIEW_NOT_FOUND', 'Review not found.');
    }

    const isSuperAdmin = roles.includes('SUPER_ADMIN');
    const shopScope = Array.isArray(actor.shopScope) ? actor.shopScope : [];
    if (!isSuperAdmin && !shopScope.includes(review.shop_id)) {
      throw new ReviewException(
        'REVIEW_FORBIDDEN',
        'Actor does not have scope over the shop owning this review.',
      );
    }

    return review;
  }

  private async writeAuditAndOutbox(
    actorUserId: string,
    action: 'reply.created' | 'reply.updated' | 'reply.deleted',
    reply: SellerReplyDocument,
    productId: string,
    requestId: string,
    session: ClientSession | null,
  ): Promise<void> {
    const opts = session ? { session } : undefined;

    await this.auditModel.create(
      [
        {
          _id: generateId(),
          actor_user_id: actorUserId,
          action,
          target_type: 'REPLY',
          target_id: reply._id,
          metadata: {
            review_id: reply.review_id,
            product_id: productId,
            shop_id: reply.shop_id,
            status: reply.status,
            version: reply.version,
          },
          request_id: requestId,
          occurred_at: new Date(),
        },
      ],
      opts,
    );

    await this.outboxModel.create(
      [
        {
          _id: generateId(),
          event_type: 'review.reply_updated',
          aggregate_type: 'REVIEW',
          aggregate_id: reply.review_id,
          topic: 'rating.events.v1',
          payload: {
            review_id: reply.review_id,
            product_id: productId,
            shop_id: reply.shop_id,
            reply_status: reply.status,
            version: reply.version,
          },
          request_id: requestId,
          status: 'PENDING',
          retry_count: 0,
          schema_version: 1,
        },
      ],
      opts,
    );
  }
}
