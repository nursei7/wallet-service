import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { Wallet } from './domain/wallet.entity';
import { Transaction } from './domain/transaction.entity';
import { OutboxEvent } from './domain/outbox-event.entity';
import { FraudAlert } from './domain/fraud-alert.entity';
import { WalletModule } from './wallet/wallet.module';
import { OutboxModule } from './outbox/outbox.module';
import { WorkerModule } from './worker/worker.module';

@Module({
  imports: [
    // 1. Load .env file
    ConfigModule.forRoot(),

    // 2. Connect to Postgres
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.DB_HOST,
      port: parseInt(process.env.DB_PORT || '5432'),
      username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      entities: [Wallet, Transaction, OutboxEvent, FraudAlert],
      synchronize: true, // Auto-create tables (Dev only - fine for this task)
      logging: false,
    }),

    // 3. Feature Modules
    WalletModule,

    // 4. Event System (Outbox Pattern + RabbitMQ)
    OutboxModule,

    // 5. Background Worker (Fraud Detection)
    WorkerModule,
  ],
  controllers: [],
  providers: [],
})
export class AppModule {}
