import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { MediaService } from './media.service';
import { S3MediaStorageAdapter } from './s3-media-storage.adapter';
import { CompleteMediaUploadDto, CreateUploadUrlDto } from './dto/media.dto';
import { MediaStatus, ReviewStatus } from '../common/enums/review-status.enum';
import { DevMediaScannerAdapter } from '../integration/media/media-scanner.port';
import { ActorContext } from '../security/context/actor-context.interface';

const VALID_SHA256 = 'a'.repeat(64);
const OTHER_SHA256 = 'b'.repeat(64);

describe('MediaService & S3MediaStorageAdapter (BE-08 Media APIs)', () => {
  const ownerActor: ActorContext = {
    userId: 'buyer-1',
    roles: ['BUYER'],
    permissions: [],
    shopScope: [],
  };
  const otherActor: ActorContext = {
    userId: 'buyer-2',
    roles: ['BUYER'],
    permissions: [],
    shopScope: [],
  };

  let reviewModel: { findById: jest.Mock; updateOne: jest.Mock };
  let mediaModel: { countDocuments: jest.Mock; create: jest.Mock; findById: jest.Mock; updateOne: jest.Mock };
  let auditModel: { create: jest.Mock };
  let storagePort: {
    generateUploadUrl: jest.Mock;
    verifyObject: jest.Mock;
    getPublicUrl: jest.Mock;
    deleteObject: jest.Mock;
  };
  let scannerPort: { scan: jest.Mock };
  let configService: { get: jest.Mock };
  let service: MediaService;

  beforeEach(() => {
    reviewModel = {
      findById: jest.fn().mockResolvedValue({
        _id: 'rev-1',
        buyer_user_id: 'buyer-1',
        status: ReviewStatus.PUBLISHED,
      }),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    mediaModel = {
      countDocuments: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({}),
      findById: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    auditModel = { create: jest.fn().mockResolvedValue({}) };
    storagePort = {
      generateUploadUrl: jest.fn().mockResolvedValue({
        media_id: 'm-1',
        object_key: 'reviews/rev-1/media-m-1.webp',
        upload_url: 'https://storage.example/signed-upload',
        expires_at: new Date('2026-12-31T12:10:00Z'),
      }),
      verifyObject: jest.fn().mockResolvedValue({
        exists: true,
        content_type: 'image/webp',
        size_bytes: 1024,
      }),
      getPublicUrl: jest.fn((key: string) => `https://cdn.taca.vn/r/${key}`),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };
    scannerPort = {
      scan: jest.fn().mockResolvedValue({ isSafe: true, scannerId: 'test-scanner' }),
    };
    configService = {
      get: jest.fn((key: string) => (key === 'NODE_ENV' ? 'test' : undefined)),
    };

    service = new MediaService(
      reviewModel as any,
      mediaModel as any,
      auditModel as any,
      storagePort as any,
      scannerPort as any,
      configService as unknown as ConfigService,
    );
  });

  describe('DTO validation', () => {
    it('rejects unsupported content_type, oversized image, and invalid sha256', () => {
      expect(
        validateSync(plainToInstance(CreateUploadUrlDto, { content_type: 'application/pdf', size_bytes: 100 })).length,
      ).toBeGreaterThan(0);
      expect(
        validateSync(
          plainToInstance(CreateUploadUrlDto, { content_type: 'image/png', size_bytes: 10 * 1024 * 1024 + 1 }),
        ).length,
      ).toBeGreaterThan(0);
      expect(
        validateSync(
          plainToInstance(CreateUploadUrlDto, { content_type: 'image/png', size_bytes: 100, sha256: 'not-hex' }),
        ).length,
      ).toBeGreaterThan(0);
      expect(
        validateSync(
          plainToInstance(CompleteMediaUploadDto, { media_id: '', object_key: 'k' }),
        ).length,
      ).toBeGreaterThan(0);
    });
  });

  describe('createUploadUrl', () => {
    it('creates media metadata and returns signed upload URL without logging it in audit', async () => {
      const res = (await service.createUploadUrl(
        'rev-1',
        { content_type: 'image/webp', size_bytes: 1024, sha256: VALID_SHA256.toUpperCase() },
        ownerActor,
        'req-m1',
      )) as { data: Record<string, unknown>; meta: Record<string, unknown> };

      expect(res.data).toMatchObject({
        object_key: 'reviews/rev-1/media-m-1.webp',
        upload_url: 'https://storage.example/signed-upload',
        status: MediaStatus.UPLOADING,
      });
      expect(res.meta).toEqual({ request_id: 'req-m1' });
      expect(mediaModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          review_id: 'rev-1',
          sha256: VALID_SHA256,
          status: MediaStatus.UPLOADING,
        }),
      );
      expect(auditModel.create).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(auditModel.create.mock.calls[0][0])).not.toContain('signed-upload');
    });

    it('rejects wrong owner, missing review, and quota exceeded', async () => {
      await expect(
        service.createUploadUrl('rev-1', { content_type: 'image/webp', size_bytes: 1024 }, otherActor, 'req-m2'),
      ).rejects.toMatchObject({ code: 'REVIEW_FORBIDDEN', httpStatus: 403 });

      reviewModel.findById.mockResolvedValue(null);
      await expect(
        service.createUploadUrl('rev-missing', { content_type: 'image/webp', size_bytes: 1024 }, ownerActor, 'req-m3'),
      ).rejects.toMatchObject({ code: 'REVIEW_NOT_FOUND', httpStatus: 404 });

      reviewModel.findById.mockResolvedValue({
        _id: 'rev-1',
        buyer_user_id: 'buyer-1',
        status: ReviewStatus.PUBLISHED,
      });
      mediaModel.countDocuments.mockResolvedValue(6);
      await expect(
        service.createUploadUrl('rev-1', { content_type: 'image/webp', size_bytes: 1024 }, ownerActor, 'req-m4'),
      ).rejects.toMatchObject({ code: 'REVIEW_MEDIA_LIMIT_EXCEEDED', httpStatus: 409 });
    });
  });

  describe('completeUpload', () => {
    const uploadingMedia = {
      _id: 'm-1',
      review_id: 'rev-1',
      object_key: 'reviews/rev-1/media-m-1.webp',
      content_type: 'image/webp',
      size_bytes: 1024,
      sha256: VALID_SHA256,
      status: MediaStatus.UPLOADING,
      deleted_at: null,
    };

    it('verifies object, marks READY, attaches media_id to review, and returns CDN URL', async () => {
      mediaModel.findById.mockResolvedValue(uploadingMedia);

      const res = await service.completeUpload(
        'rev-1',
        { media_id: 'm-1', object_key: uploadingMedia.object_key, sha256: VALID_SHA256 },
        ownerActor,
        'req-c1',
      );

      expect(res).toEqual({
        data: {
          media_id: 'm-1',
          status: MediaStatus.READY,
          url: 'https://cdn.taca.vn/r/reviews/rev-1/media-m-1.webp',
        },
        meta: { request_id: 'req-c1' },
      });
      expect(mediaModel.updateOne).toHaveBeenCalledWith(
        { _id: 'm-1' },
        { $set: { status: MediaStatus.READY } },
      );
      expect(reviewModel.updateOne).toHaveBeenCalledWith(
        { _id: 'rev-1' },
        { $addToSet: { media_ids: 'm-1' } },
      );
    });

    it('rejects cross-review media, wrong object_key, and wrong sha256', async () => {
      mediaModel.findById.mockResolvedValue({ ...uploadingMedia, review_id: 'rev-other' });
      await expect(
        service.completeUpload(
          'rev-1',
          { media_id: 'm-1', object_key: uploadingMedia.object_key, sha256: VALID_SHA256 },
          ownerActor,
          'req-c2',
        ),
      ).rejects.toMatchObject({ code: 'REVIEW_MEDIA_INVALID', httpStatus: 400 });

      mediaModel.findById.mockResolvedValue(uploadingMedia);
      await expect(
        service.completeUpload(
          'rev-1',
          { media_id: 'm-1', object_key: 'reviews/rev-1/wrong.webp', sha256: VALID_SHA256 },
          ownerActor,
          'req-c3',
        ),
      ).rejects.toMatchObject({ code: 'REVIEW_MEDIA_INVALID', httpStatus: 400 });

      await expect(
        service.completeUpload(
          'rev-1',
          { media_id: 'm-1', object_key: uploadingMedia.object_key, sha256: OTHER_SHA256 },
          ownerActor,
          'req-c4',
        ),
      ).rejects.toMatchObject({ code: 'REVIEW_MEDIA_INVALID', httpStatus: 400 });
    });

    it('rejects missing object or HEAD metadata mismatch', async () => {
      mediaModel.findById.mockResolvedValue(uploadingMedia);
      storagePort.verifyObject.mockResolvedValue({ exists: false });
      await expect(
        service.completeUpload(
          'rev-1',
          { media_id: 'm-1', object_key: uploadingMedia.object_key, sha256: VALID_SHA256 },
          ownerActor,
          'req-c5',
        ),
      ).rejects.toMatchObject({ code: 'REVIEW_MEDIA_INVALID', httpStatus: 400 });

      storagePort.verifyObject.mockResolvedValue({
        exists: true,
        content_type: 'image/png',
        size_bytes: 1024,
      });
      await expect(
        service.completeUpload(
          'rev-1',
          { media_id: 'm-1', object_key: uploadingMedia.object_key, sha256: VALID_SHA256 },
          ownerActor,
          'req-c6',
        ),
      ).rejects.toMatchObject({ code: 'REVIEW_MEDIA_INVALID', httpStatus: 400 });

      storagePort.verifyObject.mockResolvedValue({
        exists: true,
        content_type: 'image/webp',
        size_bytes: 2048,
      });
      await expect(
        service.completeUpload(
          'rev-1',
          { media_id: 'm-1', object_key: uploadingMedia.object_key, sha256: VALID_SHA256 },
          ownerActor,
          'req-c7',
        ),
      ).rejects.toMatchObject({ code: 'REVIEW_MEDIA_INVALID', httpStatus: 400 });
    });

    it('marks media REJECTED when scanner reports unsafe', async () => {
      mediaModel.findById.mockResolvedValue(uploadingMedia);
      scannerPort.scan.mockResolvedValue({ isSafe: false, reason: 'MALWARE' });

      await expect(
        service.completeUpload(
          'rev-1',
          { media_id: 'm-1', object_key: uploadingMedia.object_key, sha256: VALID_SHA256 },
          ownerActor,
          'req-c8',
        ),
      ).rejects.toMatchObject({ code: 'REVIEW_MEDIA_INVALID', httpStatus: 400 });

      expect(mediaModel.updateOne).toHaveBeenCalledWith(
        { _id: 'm-1' },
        { $set: { status: MediaStatus.REJECTED } },
      );
    });

    it('keeps media in SCANNING status in production when only DevMediaScannerAdapter is bound', async () => {
      mediaModel.findById.mockResolvedValue(uploadingMedia);
      configService.get.mockImplementation((key: string) =>
        key === 'NODE_ENV' ? 'production' : undefined,
      );
      const prodService = new MediaService(
        reviewModel as any,
        mediaModel as any,
        auditModel as any,
        storagePort as any,
        new DevMediaScannerAdapter(),
        configService as unknown as ConfigService,
      );

      const res = await prodService.completeUpload(
        'rev-1',
        { media_id: 'm-1', object_key: uploadingMedia.object_key, sha256: VALID_SHA256 },
        ownerActor,
        'req-c9',
      );

      expect(res).toEqual({
        data: { media_id: 'm-1', status: MediaStatus.SCANNING, url: null },
        meta: { request_id: 'req-c9' },
      });
    });
  });

  describe('S3MediaStorageAdapter', () => {
    it('throws 503 REVIEW_DEPENDENCY_UNAVAILABLE (not 501) when S3_ENABLED is false', async () => {
      const adapter = new S3MediaStorageAdapter({
        get: jest.fn((key: string) => (key === 'S3_ENABLED' ? false : undefined)),
      } as unknown as ConfigService);

      await expect(
        adapter.generateUploadUrl('rev-1', 'm-1', 'image/webp', 600),
      ).rejects.toMatchObject({ code: 'REVIEW_DEPENDENCY_UNAVAILABLE', httpStatus: 503 });
    });

    it('generates a SigV4 presigned PUT URL when S3_ENABLED is true', async () => {
      const values: Record<string, unknown> = {
        S3_ENABLED: true,
        S3_ENDPOINT: 'http://localhost:9000',
        S3_REGION: 'us-east-1',
        S3_BUCKET: 'rating-media',
        S3_ACCESS_KEY: 'minioadmin',
        S3_SECRET_KEY: 'minioadmin123',
        S3_FORCE_PATH_STYLE: true,
      };
      const adapter = new S3MediaStorageAdapter({
        get: jest.fn((key: string) => values[key]),
      } as unknown as ConfigService);

      const result = await adapter.generateUploadUrl('rev-1', 'm-1', 'image/webp', 600);
      expect(result.object_key).toBe('reviews/rev-1/media-m-1.webp');
      expect(result.upload_url).toContain('http://localhost:9000/rating-media/reviews/rev-1/media-m-1.webp');
      expect(result.upload_url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
      expect(result.upload_url).toContain('X-Amz-Signature=');
    });
  });
});
