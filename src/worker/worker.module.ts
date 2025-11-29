import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Transaction } from '../domain/transaction.entity';
import { FraudAlert } from '../domain/fraud-alert.entity';
import { OutboxModule } from '../outbox/outbox.module';
import { FraudDetectionService } from './fraud-detection.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Transaction, FraudAlert]),
    OutboxModule, // Provides RabbitMQService
  ],
  providers: [FraudDetectionService],
  exports: [FraudDetectionService],
})
export class WorkerModule {}
