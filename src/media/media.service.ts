import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Review, ReviewDocument } from '../review/schemas/review.schema';
import { ReviewMedia, ReviewMediaDocument } from '../review/schemas/review-media.schema';
import { ReviewAudit } from '../review/schemas/review-audit.schema';
import {
  ALLOWED_MEDIA_CONTENT_TYPES,
  CompleteMediaUploadDto,
  CreateUploadUrlDto,
} from './dto/media.dto';
import { MEDIA_STORAGE_PORT, MediaStoragePort } from '../integration/media/media-storage.port';
import {
  DevMediaScannerAdapter,
  MEDIA_SCANNER_PORT,
  MediaScannerPort,
} from '../integration/media/media-scanner.port';
import { ActorContext } from '../security/context/actor-context.interface';
import { MediaStatus, ReviewStatus } from '../common/enums/review-status.enum';
import { REVIEW_LIMITS } from '../common/constants/review.constants';
import { ReviewException } from '../common/filters/http-exception.filter';
import { generateId } from '../common/utils/uuid.util';

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    @InjectModel(Review.name) private readonly reviewModel: Model<ReviewDocument>,
    @InjectModel(ReviewMedia.name) private readonly mediaModel: Model<ReviewMediaDocument>,
    @InjectModel(ReviewAudit.name) private readonly auditModel: Model<ReviewAudit>,
    @Inject(MEDIA_STORAGE_PORT) private readonly mediaStorage: MediaStoragePort,
    @Inject(MEDIA_SCANNER_PORT) private readonly mediaScanner: MediaScannerPort,
    private readonly config: ConfigService,
  ) {}

  async createUploadUrl(
    reviewId: string,
    dto: CreateUploadUrlDto,
    actor: ActorContext,
    requestId: string,
  ): Promise<object> {
    await this.loadOwnedReview(reviewId, actor);

    const maxCount = this.getMaxMediaCount();
    const maxSizeBytes = this.getMaxImageSizeBytes();
    const ttlSeconds = this.getSignedUrlTtlSeconds();

    if (!(ALLOWED_MEDIA_CONTENT_TYPES as readonly string[]).includes(dto.content_type)) {
      throw new ReviewException(
        'REVIEW_MEDIA_INVALID',
        `Unsupported media content_type: ${dto.content_type}`,
      );
    }

    if (!Number.isInteger(dto.size_bytes) || dto.size_bytes < 1 || dto.size_bytes > maxSizeBytes) {
      throw new ReviewException(
        'REVIEW_MEDIA_INVALID',
        `Media size_bytes must be between 1 and ${maxSizeBytes}.`,
      );
    }

    const activeMediaCount = await this.mediaModel.countDocuments({
      review_id: reviewId,
      status: { $in: [MediaStatus.UPLOADING, MediaStatus.SCANNING, MediaStatus.READY] },
      deleted_at: null,
    });

    if (activeMediaCount >= maxCount) {
      throw new ReviewException(
        'REVIEW_MEDIA_LIMIT_EXCEEDED',
        `Maximum ${maxCount} media files per review.`,
      );
    }

    const mediaId = generateId();
    const presigned = await this.mediaStorage.generateUploadUrl(
      reviewId,
      mediaId,
      dto.content_type,
      ttlSeconds,
    );

    const normalizedSha256 = dto.sha256 ? dto.sha256.toLowerCase() : undefined;

    await this.mediaModel.create({
      _id: mediaId,
      review_id: reviewId,
      object_key: presigned.object_key,
      content_type: dto.content_type,
      size_bytes: dto.size_bytes,
      sha256: normalizedSha256,
      sort_order: activeMediaCount,
      status: MediaStatus.UPLOADING,
      deleted_at: null,
    });

    // Redacted audit metadata — never log or store signed URLs
    await this.auditModel.create({
      _id: generateId(),
      actor_user_id: actor.userId,
      action: 'media.upload_requested',
      target_type: 'MEDIA',
      target_id: mediaId,
      metadata: {
        review_id: reviewId,
        content_type: dto.content_type,
        size_bytes: dto.size_bytes,
      },
      request_id: requestId,
      occurred_at: new Date(),
    });

    return {
      data: {
        media_id: mediaId,
        object_key: presigned.object_key,
        upload_url: presigned.upload_url,
        expires_at: presigned.expires_at,
        status: MediaStatus.UPLOADING,
      },
      meta: { request_id: requestId },
    };
  }

  async completeUpload(
    reviewId: string,
    dto: CompleteMediaUploadDto,
    actor: ActorContext,
    requestId: string,
  ): Promise<object> {
    await this.loadOwnedReview(reviewId, actor);

    const media = await this.mediaModel.findById(dto.media_id);
    if (!media || media.deleted_at) {
      throw new ReviewException('REVIEW_MEDIA_INVALID', 'Media record not found.');
    }

    if (media.review_id !== reviewId) {
      throw new ReviewException('REVIEW_MEDIA_INVALID', 'Media does not belong to this review.');
    }

    if (media.object_key !== dto.object_key) {
      throw new ReviewException('REVIEW_MEDIA_INVALID', 'Media object_key does not match.');
    }

    const suppliedSha256 = dto.sha256 ? dto.sha256.toLowerCase() : undefined;
    if (media.sha256 && (!suppliedSha256 || media.sha256.toLowerCase() !== suppliedSha256)) {
      throw new ReviewException('REVIEW_MEDIA_INVALID', 'Media sha256 checksum does not match.');
    }

    if (media.status === MediaStatus.READY) {
      return {
        data: {
          media_id: media._id,
          status: MediaStatus.READY,
          url: this.mediaStorage.getPublicUrl(media.object_key),
        },
        meta: { request_id: requestId },
      };
    }

    if (media.status !== MediaStatus.UPLOADING && media.status !== MediaStatus.SCANNING) {
      throw new ReviewException(
        'REVIEW_MEDIA_INVALID',
        `Media cannot be completed from status ${media.status}.`,
      );
    }

    const verification = await this.mediaStorage.verifyObject(media.object_key);
    const maxSizeBytes = this.getMaxImageSizeBytes();

    if (!verification.exists) {
      throw new ReviewException('REVIEW_MEDIA_INVALID', 'Uploaded object was not found in storage.');
    }

    const actualContentType = verification.content_type?.split(';')[0]?.trim().toLowerCase();
    if (!actualContentType || actualContentType !== media.content_type.toLowerCase()) {
      throw new ReviewException('REVIEW_MEDIA_INVALID', 'Uploaded object content_type mismatch.');
    }

    if (
      verification.size_bytes === undefined ||
      verification.size_bytes < 1 ||
      verification.size_bytes > maxSizeBytes ||
      verification.size_bytes !== media.size_bytes
    ) {
      throw new ReviewException('REVIEW_MEDIA_INVALID', 'Uploaded object size_bytes mismatch.');
    }

    const sha256ToPersist = media.sha256 ?? suppliedSha256;

    // Move to SCANNING before invoking scanner
    await this.mediaModel.updateOne(
      { _id: media._id },
      {
        $set: {
          status: MediaStatus.SCANNING,
          ...(sha256ToPersist ? { sha256: sha256ToPersist } : {}),
        },
      },
    );

    // Fail-safe in production when only the dev no-op scanner is configured
    const nodeEnv = this.config.get<string>('NODE_ENV') ?? process.env['NODE_ENV'];
    if (nodeEnv === 'production' && this.mediaScanner instanceof DevMediaScannerAdapter) {
      this.logger.warn(
        `Production media scanner not configured; keeping media ${media._id} in SCANNING status.`,
      );
      return {
        data: {
          media_id: media._id,
          status: MediaStatus.SCANNING,
          url: null,
        },
        meta: { request_id: requestId },
      };
    }

    const scanResult = await this.mediaScanner.scan(media._id, media.object_key);

    if (!scanResult.isSafe) {
      await this.mediaModel.updateOne(
        { _id: media._id },
        { $set: { status: MediaStatus.REJECTED } },
      );

      await this.auditModel.create({
        _id: generateId(),
        actor_user_id: actor.userId,
        action: 'media.rejected',
        target_type: 'MEDIA',
        target_id: media._id,
        metadata: {
          review_id: reviewId,
          reason: scanResult.reason ?? 'SCAN_REJECTED',
          scanner_id: scanResult.scannerId,
        },
        request_id: requestId,
        occurred_at: new Date(),
      });

      throw new ReviewException('REVIEW_MEDIA_INVALID', 'Media rejected by security scan.');
    }

    await this.mediaModel.updateOne(
      { _id: media._id },
      { $set: { status: MediaStatus.READY } },
    );

    await this.reviewModel.updateOne(
      { _id: reviewId },
      { $addToSet: { media_ids: media._id } },
    );

    await this.auditModel.create({
      _id: generateId(),
      actor_user_id: actor.userId,
      action: 'media.completed',
      target_type: 'MEDIA',
      target_id: media._id,
      metadata: {
        review_id: reviewId,
        content_type: media.content_type,
        size_bytes: media.size_bytes,
        scanner_id: scanResult.scannerId,
      },
      request_id: requestId,
      occurred_at: new Date(),
    });

    return {
      data: {
        media_id: media._id,
        status: MediaStatus.READY,
        url: this.mediaStorage.getPublicUrl(media.object_key),
      },
      meta: { request_id: requestId },
    };
  }

  private async loadOwnedReview(reviewId: string, actor: ActorContext): Promise<ReviewDocument> {
    if (!actor || !actor.userId) {
      throw new ReviewException('REVIEW_UNAUTHENTICATED', 'Authentication required.');
    }

    const review = await this.reviewModel.findById(reviewId);
    if (!review || review.status === ReviewStatus.DELETED) {
      throw new ReviewException('REVIEW_NOT_FOUND', 'Review not found.');
    }

    if (review.buyer_user_id !== actor.userId) {
      throw new ReviewException('REVIEW_FORBIDDEN', 'You do not own this review.');
    }

    return review;
  }

  private getMaxMediaCount(): number {
    const val = Number(this.config.get('REVIEW_MEDIA_MAX_COUNT'));
    return Number.isInteger(val) && val > 0 ? val : REVIEW_LIMITS.mediaMaxCount;
  }

  private getMaxImageSizeBytes(): number {
    const val = Number(this.config.get('REVIEW_IMAGE_MAX_SIZE_BYTES'));
    return Number.isInteger(val) && val > 0 ? val : REVIEW_LIMITS.imageMaxSizeBytes;
  }

  private getSignedUrlTtlSeconds(): number {
    const val = Number(this.config.get('MEDIA_SIGNED_URL_TTL_SECONDS'));
    return Number.isInteger(val) && val > 0 ? val : 600;
  }
}
