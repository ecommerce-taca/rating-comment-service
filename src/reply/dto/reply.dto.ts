import { Transform } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator';
import { REVIEW_LIMITS } from '../../common/constants/review.constants';

export class CreateReplyDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Reply content must not be empty.' })
  @MaxLength(REVIEW_LIMITS.replyMaxLength)
  content!: string;
}

export class UpdateReplyDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Reply content must not be empty.' })
  @MaxLength(REVIEW_LIMITS.replyMaxLength)
  content!: string;

  @IsInt()
  @Min(1)
  version!: number;
}

export class DeleteReplyDto {
  @IsInt()
  @Min(1)
  version!: number;
}
