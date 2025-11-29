import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { OutboxEvent } from '../domain/outbox-event.entity';
import { OutboxRelayService } from './outbox-relay.service';
import { RabbitMQService } from './rabbitmq.service';

@Module({
  imports: [
    ScheduleModule.forRoot(), // Enable scheduling for the cron job
    TypeOrmModule.forFeature([OutboxEvent]),
  ],
  providers: [RabbitMQService, OutboxRelayService],
  exports: [RabbitMQService, OutboxRelayService], // Export for use in worker
})
export class OutboxModule {}
