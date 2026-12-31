import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { REVIEW_LIMITS } from '../../common/constants/review.constants';

export const ALLOWED_MEDIA_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AllowedMediaContentType = (typeof ALLOWED_MEDIA_CONTENT_TYPES)[number];

export class CreateUploadUrlDto {
  @IsString()
  @IsIn(ALLOWED_MEDIA_CONTENT_TYPES, {
    message: `content_type must be one of: ${ALLOWED_MEDIA_CONTENT_TYPES.join(', ')}`,
  })
  content_type!: AllowedMediaContentType;

  @IsInt()
  @Min(1)
  @Max(REVIEW_LIMITS.imageMaxSizeBytes)
  size_bytes!: number;

  @IsOptional()
  @IsString()
  @Matches(/^[a-fA-F0-9]{64}$/, { message: 'sha256 must be a 64-character hex digest.' })
  sha256?: string;
}

export class CompleteMediaUploadDto {
  @IsString()
  @IsNotEmpty()
  media_id!: string;

  @IsString()
  @IsNotEmpty()
  object_key!: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-fA-F0-9]{64}$/, { message: 'sha256 must be a 64-character hex digest.' })
  sha256?: string;
}
