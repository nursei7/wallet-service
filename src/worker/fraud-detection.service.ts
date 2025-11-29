import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, MoreThan } from 'typeorm';
import { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { RabbitMQService } from '../outbox/rabbitmq.service';
import { Transaction, TransactionType } from '../domain/transaction.entity';
import {
  FraudAlert,
  FraudAlertType,
  FraudAlertStatus,
} from '../domain/fraud-alert.entity';

interface WalletEvent {
  eventId: string;
  eventType: string;
  payload: {
    walletId: string;
    amount?: number;
    transactionId?: string;
    fromWalletId?: string;
    toWalletId?: string;
    debitTransactionId?: string;
  };
  publishedAt: string;
}

/**
 * FraudDetectionService - Background worker that consumes wallet events
 *
 * Implements real fraud detection logic:
 * 1. RAPID_WITHDRAWALS: Flags wallets with >5 withdrawals in 1 minute
 * 2. LARGE_TRANSFER: Flags transfers over a threshold amount
 *
 * Features:
 * - Idempotent processing (won't create duplicate alerts for same event)
 * - Manual ACK for reliable message processing
 * - Dead Letter Queue for failed messages
 * - Graceful shutdown
 */
@Injectable()
export class FraudDetectionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FraudDetectionService.name);
  private consumerTag: string | null = null;

  // Fraud detection thresholds
  private readonly RAPID_WITHDRAWAL_THRESHOLD = 5; // Max withdrawals in window
  private readonly RAPID_WITHDRAWAL_WINDOW_MS = 60 * 1000; // 1 minute
  private readonly LARGE_TRANSFER_THRESHOLD = 100000; // $1000 in cents

  constructor(
    private readonly rabbitMQService: RabbitMQService,
    @InjectRepository(Transaction)
    private readonly transactionRepository: Repository<Transaction>,
    @InjectRepository(FraudAlert)
    private readonly fraudAlertRepository: Repository<FraudAlert>,
  ) {}

  async onModuleInit() {
    // Wait for RabbitMQ connection
    await this.waitForConnection();
    await this.startConsuming();
  }

  async onModuleDestroy() {
    await this.stopConsuming();
  }

  /**
   * Wait for RabbitMQ connection to be ready
   */
  private async waitForConnection(): Promise<void> {
    let attempts = 0;
    const maxAttempts = 30;

    while (!this.rabbitMQService.isConnected() && attempts < maxAttempts) {
      this.logger.log('Waiting for RabbitMQ connection...');
      await this.sleep(1000);
      attempts++;
    }

    if (!this.rabbitMQService.isConnected()) {
      this.logger.error('Failed to connect to RabbitMQ after 30 attempts');
    }
  }

  /**
   * Start consuming messages from the queue
   */
  async startConsuming(): Promise<void> {
    const channelWrapper = this.rabbitMQService.getChannelWrapper();

    if (!channelWrapper) {
      this.logger.error('Cannot start consuming: no channel available');
      return;
    }

    try {
      await channelWrapper.addSetup((channel: ConfirmChannel) =>
        this.setupConsumer(channel),
      );
    } catch (error) {
      this.logger.error('Error starting consumer:', error);
    }
  }

  /**
   * Setup the consumer on the channel
   */
  private async setupConsumer(channel: ConfirmChannel): Promise<void> {
    // Set prefetch to process one message at a time
    await channel.prefetch(1);

    // Start consuming
    const result = await channel.consume(
      this.rabbitMQService.QUEUE_NAME,
      (msg: ConsumeMessage | null) => {
        if (msg) {
          void this.handleMessage(msg, channel);
        }
      },
      {
        noAck: false, // Manual acknowledgment
      },
    );

    this.consumerTag = result.consumerTag;
    this.logger.log(
      `✅ Fraud Detection Worker started (consumer: ${this.consumerTag})`,
    );
  }

  /**
   * Stop consuming messages
   */
  async stopConsuming(): Promise<void> {
    if (this.consumerTag) {
      const channelWrapper = this.rabbitMQService.getChannelWrapper();
      if (channelWrapper) {
        try {
          await channelWrapper.addSetup(async (channel: ConfirmChannel) => {
            await channel.cancel(this.consumerTag!);
          });
          this.logger.log('Fraud Detection Worker stopped');
        } catch (error) {
          this.logger.error('Error stopping consumer:', error);
        }
      }
    }
  }

  /**
   * Handle incoming message
   */
  private async handleMessage(
    msg: ConsumeMessage,
    channel: ConfirmChannel,
  ): Promise<void> {
    const startTime = Date.now();

    try {
      const content = msg.content.toString();
      const event = JSON.parse(content) as WalletEvent;

      this.logger.debug(
        `Processing event: ${event.eventType} (${event.eventId})`,
      );

      // Process based on event type
      await this.processEvent(event);

      // Acknowledge successful processing
      channel.ack(msg);

      const duration = Date.now() - startTime;
      this.logger.debug(`Event ${event.eventId} processed in ${duration}ms`);
    } catch (error) {
      this.logger.error('Error processing message:', error);

      // Check retry count from headers
      const retryCount = this.getRetryCount(msg);

      if (retryCount >= 3) {
        // Max retries reached - send to DLQ
        this.logger.warn(`Message exceeded max retries, sending to DLQ`);
        channel.nack(msg, false, false); // Don't requeue, send to DLX
      } else {
        // Requeue for retry
        this.logger.warn(`Requeueing message (retry ${retryCount + 1}/3)`);
        channel.nack(msg, false, true); // Requeue
      }
    }
  }

  /**
   * Process event based on type
   */
  private async processEvent(event: WalletEvent): Promise<void> {
    const { eventType, payload, eventId } = event;

    // Check for idempotency - skip if already processed
    const existingAlert = await this.fraudAlertRepository.findOne({
      where: { event_id: eventId },
    });

    if (existingAlert) {
      this.logger.debug(`Event ${eventId} already processed, skipping`);
      return;
    }

    switch (eventType) {
      case 'FundsWithdrawn':
        await this.checkRapidWithdrawals(payload.walletId, eventId);
        break;

      case 'TransferCompleted':
        await this.checkLargeTransfer(event);
        if (payload.fromWalletId) {
          await this.checkRapidWithdrawals(payload.fromWalletId, eventId);
        }
        break;

      default:
        // Other events - just log
        this.logger.debug(`Event ${eventType} - no fraud check needed`);
    }
  }

  /**
   * Check for rapid withdrawals (>threshold in 1 minute)
   */
  private async checkRapidWithdrawals(
    walletId: string,
    eventId: string,
  ): Promise<void> {
    const oneMinuteAgo = new Date(Date.now() - this.RAPID_WITHDRAWAL_WINDOW_MS);

    // Count recent withdrawals and transfer-outs
    const recentWithdrawals = await this.transactionRepository.count({
      where: [
        {
          wallet_id: walletId,
          type: TransactionType.WITHDRAW,
          created_at: MoreThan(oneMinuteAgo),
        },
        {
          wallet_id: walletId,
          type: TransactionType.TRANSFER_OUT,
          created_at: MoreThan(oneMinuteAgo),
        },
      ],
    });

    if (recentWithdrawals > this.RAPID_WITHDRAWAL_THRESHOLD) {
      // Check if we already have an active alert for this wallet
      const existingActiveAlert = await this.fraudAlertRepository.findOne({
        where: {
          wallet_id: walletId,
          type: FraudAlertType.RAPID_WITHDRAWALS,
          status: FraudAlertStatus.ACTIVE,
        },
      });

      if (!existingActiveAlert) {
        // Create new fraud alert
        const alert = this.fraudAlertRepository.create({
          wallet_id: walletId,
          type: FraudAlertType.RAPID_WITHDRAWALS,
          status: FraudAlertStatus.ACTIVE,
          description: `Wallet ${walletId} has ${recentWithdrawals} withdrawals/transfers in the last minute (threshold: ${this.RAPID_WITHDRAWAL_THRESHOLD})`,
          metadata: {
            withdrawalCount: recentWithdrawals,
            threshold: this.RAPID_WITHDRAWAL_THRESHOLD,
            windowMs: this.RAPID_WITHDRAWAL_WINDOW_MS,
          },
          event_id: eventId,
        });

        await this.fraudAlertRepository.save(alert);

        this.logger.warn(
          `🚨 FRAUD ALERT: Rapid withdrawals detected for wallet ${walletId}`,
        );
        this.logger.warn(`   Withdrawals in last minute: ${recentWithdrawals}`);
      }
    }
  }

  /**
   * Check for large transfers
   */
  private async checkLargeTransfer(event: WalletEvent): Promise<void> {
    const { payload, eventId } = event;
    const amount = payload.amount || 0;

    if (amount >= this.LARGE_TRANSFER_THRESHOLD && payload.fromWalletId) {
      const alert = this.fraudAlertRepository.create({
        wallet_id: payload.fromWalletId,
        type: FraudAlertType.LARGE_TRANSFER,
        status: FraudAlertStatus.ACTIVE,
        description: `Large transfer of ${amount} cents from ${payload.fromWalletId} to ${payload.toWalletId}`,
        metadata: {
          amount,
          threshold: this.LARGE_TRANSFER_THRESHOLD,
          fromWalletId: payload.fromWalletId,
          toWalletId: payload.toWalletId,
          transactionId: payload.debitTransactionId,
        },
        event_id: eventId,
      });

      await this.fraudAlertRepository.save(alert);

      this.logger.warn(
        `🚨 FRAUD ALERT: Large transfer detected - ${amount} cents`,
      );
    }
  }

  /**
   * Get retry count from message headers
   */
  private getRetryCount(msg: ConsumeMessage): number {
    const headers = msg.properties.headers as
      | Record<string, unknown>
      | undefined;
    if (!headers) return 0;

    const xDeath = headers['x-death'] as Array<{ count: number }> | undefined;

    if (xDeath && xDeath.length > 0) {
      return xDeath[0].count || 0;
    }

    return 0;
  }

  /**
   * Helper: Sleep for given milliseconds
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Get fraud alert statistics
   */
  async getStats(): Promise<{
    active: number;
    resolved: number;
    total: number;
  }> {
    const active = await this.fraudAlertRepository.count({
      where: { status: FraudAlertStatus.ACTIVE },
    });
    const resolved = await this.fraudAlertRepository.count({
      where: { status: FraudAlertStatus.RESOLVED },
    });

    return { active, resolved, total: active + resolved };
  }
}
