import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Wallet } from '../domain/wallet.entity';
import { Transaction } from '../domain/transaction.entity';
import { OutboxEvent } from '../domain/outbox-event.entity';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  imports: [
    // Register entities for dependency injection
    TypeOrmModule.forFeature([Wallet, Transaction, OutboxEvent]),
  ],
  controllers: [WalletController],
  providers: [WalletService],
  exports: [WalletService], // Export for use in other modules (e.g., Worker)
})
export class WalletModule {}
