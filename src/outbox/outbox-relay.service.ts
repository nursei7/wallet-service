import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThan } from 'typeorm';
import { OutboxEvent } from '../domain/outbox-event.entity';
import { RabbitMQService } from './rabbitmq.service';

/**
 * OutboxRelayService - Implements the Transactional Outbox Pattern
 *
 * This service:
 * 1. Polls the outbox_events table for unpublished events
 * 2. Publishes them to RabbitMQ
 * 3. Marks them as published
 *
 * This pattern ensures:
 * - At-least-once delivery guarantee
 * - No lost events even if RabbitMQ is temporarily down
 * - Consistent ordering of events
 */
@Injectable()
export class OutboxRelayService implements OnModuleInit {
  private readonly logger = new Logger(OutboxRelayService.name);
  private isProcessing = false;

  // Configuration
  private readonly BATCH_SIZE = 50;
  private readonly MAX_RETRIES = 3;

  constructor(
    @InjectRepository(OutboxEvent)
    private readonly outboxRepository: Repository<OutboxEvent>,
    private readonly rabbitMQService: RabbitMQService,
  ) {}

  onModuleInit() {
    this.logger.log('OutboxRelayService initialized');
    // Initial processing on startup (in case there are pending events)
    setTimeout(() => {
      void this.processOutbox();
    }, 2000);
  }

  /**
   * Scheduled job to process outbox events
   * Runs every 2 seconds
   */
  @Cron(CronExpression.EVERY_SECOND)
  async handleCron() {
    await this.processOutbox();
  }

  /**
   * Main processing loop - fetches and publishes unpublished events
   */
  async processOutbox(): Promise<void> {
    // Prevent concurrent processing
    if (this.isProcessing) {
      return;
    }

    // Check if RabbitMQ is connected
    if (!this.rabbitMQService.isConnected()) {
      return;
    }

    this.isProcessing = true;

    try {
      // Fetch unpublished events ordered by creation time
      const events = await this.outboxRepository.find({
        where: { published: false },
        order: { created_at: 'ASC' },
        take: this.BATCH_SIZE,
      });

      if (events.length === 0) {
        return;
      }

      this.logger.log(`Processing ${events.length} outbox events...`);

      let successCount = 0;
      let failCount = 0;

      for (const event of events) {
        const published = await this.publishEvent(event);

        if (published) {
          // Mark as published
          await this.outboxRepository.update(event.id, { published: true });
          successCount++;
        } else {
          failCount++;
          // Log failure but continue with other events
          this.logger.warn(
            `Failed to publish event ${event.id} (${event.type})`,
          );
        }
      }

      if (successCount > 0) {
        this.logger.log(`✅ Published ${successCount} events to RabbitMQ`);
      }
      if (failCount > 0) {
        this.logger.warn(`⚠️ Failed to publish ${failCount} events`);
      }
    } catch (error) {
      this.logger.error('Error processing outbox:', error);
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Publish a single event to RabbitMQ
   */
  private async publishEvent(event: OutboxEvent): Promise<boolean> {
    try {
      return await this.rabbitMQService.publish(
        event.type,
        event.payload,
        event.id,
      );
    } catch (error) {
      this.logger.error(`Error publishing event ${event.id}:`, error);
      return false;
    }
  }

  /**
   * Manual trigger for processing (useful for testing)
   */
  async triggerProcessing(): Promise<{ processed: number }> {
    const beforeCount = await this.outboxRepository.count({
      where: { published: false },
    });

    await this.processOutbox();

    const afterCount = await this.outboxRepository.count({
      where: { published: false },
    });

    return { processed: beforeCount - afterCount };
  }

  /**
   * Get outbox statistics
   */
  async getStats(): Promise<{
    pending: number;
    published: number;
    total: number;
  }> {
    const pending = await this.outboxRepository.count({
      where: { published: false },
    });
    const published = await this.outboxRepository.count({
      where: { published: true },
    });

    return {
      pending,
      published,
      total: pending + published,
    };
  }

  /**
   * Cleanup old published events (optional maintenance)
   * Events older than 7 days that are already published can be archived/deleted
   */
  async cleanupOldEvents(daysOld: number = 7): Promise<number> {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - daysOld);

    const result = await this.outboxRepository.delete({
      published: true,
      created_at: LessThan(cutoffDate),
    });

    if (result.affected && result.affected > 0) {
      this.logger.log(`Cleaned up ${result.affected} old events`);
    }

    return result.affected || 0;
  }
}
