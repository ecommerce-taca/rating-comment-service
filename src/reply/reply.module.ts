import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Review, ReviewSchema } from '../review/schemas/review.schema';
import { SellerReply, SellerReplySchema } from '../review/schemas/seller-reply.schema';
import { ReviewAudit, ReviewAuditSchema } from '../review/schemas/review-audit.schema';
import { OutboxEvent, OutboxEventSchema } from '../outbox/schemas/outbox-event.schema';
import { ReplyController } from './reply.controller';
import { ReplyService } from './reply.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Review.name, schema: ReviewSchema },
      { name: SellerReply.name, schema: SellerReplySchema },
      { name: ReviewAudit.name, schema: ReviewAuditSchema },
      { name: OutboxEvent.name, schema: OutboxEventSchema },
    ]),
  ],
  controllers: [ReplyController],
  providers: [ReplyService],
  exports: [ReplyService],
})
export class ReplyModule {}
