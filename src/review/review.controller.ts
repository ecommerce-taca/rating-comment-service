import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { CreateReviewDto } from './dto/create-review.dto';
import { UpdateReviewDto } from './dto/update-review.dto';
import { ListReviewsQueryDto, DeleteReviewDto } from './dto/list-reviews-query.dto';
import { ReviewService } from './review.service';
import { ReviewException } from '../common/filters/http-exception.filter';
import { Actor, OptionalActor } from '../security/context/actor-context.decorator';
import { ActorContext } from '../security/context/actor-context.interface';
import { ActorContextGuard } from '../security/guards/actor-context.guard';
import { AuthenticatedGuard } from '../security/guards/authenticated.guard';

const ADMIN_REVIEW_READ_ROLES = new Set([
  'SUPER_ADMIN',
  'RISK_MANAGER',
  'CATALOG_ADMIN',
  'SUPPORT_VIEWER',
]);

@Controller()
export class ReviewController {
  constructor(private readonly reviews: ReviewService) {}

  private assertAdminRead(actor: ActorContext): void {
    if (!actor || !actor.userId) {
      throw new ReviewException('REVIEW_UNAUTHENTICATED', 'Authentication required.');
    }
    const allowed = Array.isArray(actor.roles) && actor.roles.some((r) => ADMIN_REVIEW_READ_ROLES.has(r));
    if (!allowed) {
      throw new ReviewException('REVIEW_FORBIDDEN', 'Actor does not have permission to read admin reviews.');
    }
  }

  /** Admin read-only — lists all reviews across the platform. */
  @Get('admin/reviews')
  adminList(
    @Query('page') page: string | undefined,
    @Query('size') size: string | undefined,
    @Query('status') status: string | undefined,
    @Query('rating') rating: string | undefined,
    @Query('q') q: string | undefined,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    this.assertAdminRead(actor);
    return this.reviews.adminList(
      {
        page: page ? Number(page) : 1,
        size: size ? Number(size) : 20,
        status,
        rating: rating ? Number(rating) : undefined,
        q,
      },
      req.requestId ?? 'unknown',
    );
  }

  /** Admin read-only — gets review detail by id. */
  @Get('admin/reviews/:reviewId')
  adminDetail(
    @Param('reviewId') reviewId: string,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    this.assertAdminRead(actor);
    return this.reviews.adminDetail(reviewId, req.requestId ?? 'unknown');
  }

  /** Authenticated buyer — lists reviews belonging to the current actor only. */
  @Get('users/me/reviews')
  @UseGuards(ActorContextGuard, AuthenticatedGuard)
  listMine(
    @Query() query: ListReviewsQueryDto,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.reviews.listMyReviews(actor, query, req.requestId ?? 'unknown');
  }

  /** Public — no authentication required. Returns published reviews + aggregate. */
  @Get('products/:productId/reviews')
  list(
    @Param('productId') productId: string,
    @Query() query: ListReviewsQueryDto,
    @Req() req: Request & { requestId?: string },
    @OptionalActor() _actor: ActorContext | null,
  ) {
    return this.reviews.list(productId, query, req.requestId ?? 'unknown');
  }

  /** Authenticated buyer — creates a verified review for a delivered order item. */
  @Post('products/:productId/reviews')
  create(
    @Param('productId') productId: string,
    @Body() dto: CreateReviewDto,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.reviews.create(productId, dto, actor, req.requestId ?? 'unknown');
  }

  /** Authenticated buyer owner — updates review within 30-day edit window. */
  @Patch('reviews/:reviewId')
  update(
    @Param('reviewId') id: string,
    @Body() dto: UpdateReviewDto,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.reviews.update(id, dto, actor, req.requestId ?? 'unknown');
  }

  /** Authenticated buyer owner — soft-deletes a review. */
  @Delete('reviews/:reviewId')
  remove(
    @Param('reviewId') id: string,
    @Body() dto: DeleteReviewDto,
    @Actor() actor: ActorContext,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.reviews.remove(id, dto, actor, req.requestId ?? 'unknown');
  }
}
