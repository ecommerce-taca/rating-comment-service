import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Review, ReviewSchema } from '../review/schemas/review.schema';
import { ReviewMedia, ReviewMediaSchema } from '../review/schemas/review-media.schema';
import { ReviewAudit, ReviewAuditSchema } from '../review/schemas/review-audit.schema';
import { MEDIA_STORAGE_PORT } from '../integration/media/media-storage.port';
import {
  DevMediaScannerAdapter,
  MEDIA_SCANNER_PORT,
} from '../integration/media/media-scanner.port';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { S3MediaStorageAdapter } from './s3-media-storage.adapter';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Review.name, schema: ReviewSchema },
      { name: ReviewMedia.name, schema: ReviewMediaSchema },
      { name: ReviewAudit.name, schema: ReviewAuditSchema },
    ]),
  ],
  controllers: [MediaController],
  providers: [
    MediaService,
    S3MediaStorageAdapter,
    {
      provide: MEDIA_STORAGE_PORT,
      useExisting: S3MediaStorageAdapter,
    },
    {
      provide: MEDIA_SCANNER_PORT,
      useClass: DevMediaScannerAdapter,
    },
  ],
  exports: [MediaService],
})
export class MediaModule {}
