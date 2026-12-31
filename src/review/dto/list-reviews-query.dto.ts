import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Transform } from 'class-transformer';
import { REVIEW_LIMITS } from '../../common/constants/review.constants';

function parseOptionalInt(raw: unknown): number | unknown {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (typeof raw === 'number') {
    return raw;
  }
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) {
    return parseInt(raw.trim(), 10);
  }
  return raw;
}

function parseOptionalBoolean(raw: unknown): boolean | unknown {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (raw === true || raw === 'true') {
    return true;
  }
  if (raw === false || raw === 'false') {
    return false;
  }
  return raw;
}

export class ListReviewsQueryDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  @Transform(({ obj, key }) => parseOptionalInt((obj as Record<string, unknown>)[key]))
  rating?: number;

  @IsOptional()
  @IsBoolean()
  @Transform(({ obj, key }) => parseOptionalBoolean((obj as Record<string, unknown>)[key]))
  with_media?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Transform(({ obj, key }) => {
    const parsed = parseOptionalInt((obj as Record<string, unknown>)[key]);
    return parsed === undefined ? 1 : parsed;
  })
  page: number = 1;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(REVIEW_LIMITS.maxPageSize)
  @Transform(({ obj, key }) => {
    const parsed = parseOptionalInt((obj as Record<string, unknown>)[key]);
    if (parsed === undefined) return REVIEW_LIMITS.defaultPageSize;
    return typeof parsed === 'number' && !Number.isNaN(parsed)
      ? Math.min(parsed, REVIEW_LIMITS.maxPageSize)
      : parsed;
  })
  size: number = REVIEW_LIMITS.defaultPageSize;

  @IsOptional()
  @IsEnum(['newest', 'rating_desc'])
  sort: 'newest' | 'rating_desc' = 'newest';
}

export class DeleteReviewDto {
  @IsInt()
  @Min(1)
  version!: number;

  @IsOptional()
  @IsString()
  reason?: string;
}
