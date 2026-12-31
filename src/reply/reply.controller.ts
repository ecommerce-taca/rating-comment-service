import { Body, Controller, Delete, HttpCode, HttpStatus, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { CreateReplyDto, DeleteReplyDto, UpdateReplyDto } from './dto/reply.dto';
import { ReplyService } from './reply.service';
import { Actor } from '../security/context/actor-context.decorator';
import { ActorContext } from '../security/context/actor-context.interface';
import { ActorContextGuard } from '../security/guards/actor-context.guard';
import { SellerGuard } from '../security/guards/seller.guard';

@Controller('seller/reviews')
@UseGuards(ActorContextGuard, SellerGuard)
export class ReplyController {
  constructor(private readonly replies: ReplyService) {}

  /** Seller owner (or staff/super admin) — creates the single reply for a review. */
  @Post(':reviewId/reply')
  @HttpCode(HttpStatus.CREATED)
  create(
    @Param('reviewId') reviewId: string,
    @Body() dto: CreateReplyDto,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.replies.create(reviewId, dto, actor, req.requestId ?? 'unknown');
  }

  /** Seller owner (or staff/super admin) — updates an existing reply with optimistic concurrency. */
  @Patch(':reviewId/reply')
  @HttpCode(HttpStatus.OK)
  update(
    @Param('reviewId') reviewId: string,
    @Body() dto: UpdateReplyDto,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.replies.update(reviewId, dto, actor, req.requestId ?? 'unknown');
  }

  /** Seller owner (or staff/super admin) — soft-deletes an existing reply. */
  @Delete(':reviewId/reply')
  @HttpCode(HttpStatus.OK)
  remove(
    @Param('reviewId') reviewId: string,
    @Body() dto: DeleteReplyDto,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.replies.remove(reviewId, dto, actor, req.requestId ?? 'unknown');
  }
}
