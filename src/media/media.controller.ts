import { Body, Controller, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { CompleteMediaUploadDto, CreateUploadUrlDto } from './dto/media.dto';
import { MediaService } from './media.service';
import { Actor } from '../security/context/actor-context.decorator';
import { ActorContext } from '../security/context/actor-context.interface';
import { ActorContextGuard } from '../security/guards/actor-context.guard';
import { AuthenticatedGuard } from '../security/guards/authenticated.guard';

@Controller('reviews')
@UseGuards(ActorContextGuard, AuthenticatedGuard)
export class MediaController {
  constructor(private readonly media: MediaService) {}

  /** Authenticated buyer owner — generates a presigned upload URL for review media. */
  @Post(':reviewId/media/upload-url')
  @HttpCode(HttpStatus.CREATED)
  createUploadUrl(
    @Param('reviewId') reviewId: string,
    @Body() dto: CreateUploadUrlDto,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.media.createUploadUrl(reviewId, dto, actor, req.requestId ?? 'unknown');
  }

  /** Authenticated buyer owner — verifies uploaded object metadata and finalizes media status. */
  @Post(':reviewId/media/complete')
  @HttpCode(HttpStatus.OK)
  completeUpload(
    @Param('reviewId') reviewId: string,
    @Body() dto: CompleteMediaUploadDto,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.media.completeUpload(reviewId, dto, actor, req.requestId ?? 'unknown');
  }
}
