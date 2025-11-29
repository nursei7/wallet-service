import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import amqp, {
  AmqpConnectionManager,
  ChannelWrapper,
} from 'amqp-connection-manager';
import { ConfirmChannel } from 'amqplib';

/**
 * RabbitMQ Service - Handles connection and message publishing
 *
 * Uses amqp-connection-manager for automatic reconnection and better reliability.
 *
 * Features:
 * - Automatic reconnection handling
 * - Publisher confirms for reliable delivery
 * - Exchange and queue setup with DLX (Dead Letter Exchange)
 */
@Injectable()
export class RabbitMQService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitMQService.name);
  private connection: AmqpConnectionManager | null = null;
  private channelWrapper: ChannelWrapper | null = null;

  // Exchange and queue names
  readonly EXCHANGE_NAME = 'wallet.events';
  readonly QUEUE_NAME = 'wallet.events.queue';
  readonly DLX_EXCHANGE = 'wallet.events.dlx';
  readonly DLQ_NAME = 'wallet.events.dlq';

  async onModuleInit() {
    await this.connect();
  }

  async onModuleDestroy() {
    await this.disconnect();
  }

  /**
   * Connect to RabbitMQ and setup exchanges/queues
   */
  async connect(): Promise<void> {
    try {
      const url =
        process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
      this.logger.log(`Connecting to RabbitMQ at ${url}...`);

      // Create connection with auto-reconnect
      this.connection = amqp.connect([url]);

      this.connection.on('connect', () => {
        this.logger.log('✅ RabbitMQ connected');
      });

      this.connection.on('disconnect', (err) => {
        this.logger.warn(
          'RabbitMQ disconnected, will auto-reconnect...',
          err?.err?.message,
        );
      });

      this.connection.on('connectFailed', (err) => {
        this.logger.error('RabbitMQ connection failed:', err?.err?.message);
      });

      // Create channel wrapper with topology setup
      this.channelWrapper = this.connection.createChannel({
        json: false,
        setup: (channel: ConfirmChannel) => this.setupTopology(channel),
      });

      // Wait for channel to be ready
      await this.channelWrapper.waitForConnect();
      this.logger.log('✅ RabbitMQ channel ready');
    } catch (error) {
      this.logger.error('Failed to connect to RabbitMQ:', error);
    }
  }

  /**
   * Setup RabbitMQ topology (exchanges, queues, bindings)
   */
  private async setupTopology(channel: ConfirmChannel): Promise<void> {
    // 1. Create Dead Letter Exchange (DLX) for failed messages
    await channel.assertExchange(this.DLX_EXCHANGE, 'direct', {
      durable: true,
    });

    // 2. Create Dead Letter Queue (DLQ)
    await channel.assertQueue(this.DLQ_NAME, {
      durable: true,
    });
    await channel.bindQueue(this.DLQ_NAME, this.DLX_EXCHANGE, 'dead');

    // 3. Create main exchange for wallet events
    await channel.assertExchange(this.EXCHANGE_NAME, 'topic', {
      durable: true,
    });

    // 4. Create main queue with DLX configuration
    await channel.assertQueue(this.QUEUE_NAME, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': this.DLX_EXCHANGE,
        'x-dead-letter-routing-key': 'dead',
      },
    });

    // 5. Bind queue to exchange (listen to all wallet events)
    await channel.bindQueue(this.QUEUE_NAME, this.EXCHANGE_NAME, 'wallet.#');

    this.logger.log('RabbitMQ topology configured:');
    this.logger.log(`  Exchange: ${this.EXCHANGE_NAME} (topic)`);
    this.logger.log(`  Queue: ${this.QUEUE_NAME}`);
    this.logger.log(`  DLX: ${this.DLX_EXCHANGE} -> ${this.DLQ_NAME}`);
  }

  /**
   * Publish an event to RabbitMQ with confirmation
   */
  async publish(
    eventType: string,
    payload: object,
    eventId: string,
  ): Promise<boolean> {
    if (!this.channelWrapper) {
      this.logger.error('Cannot publish: channel not available');
      return false;
    }

    try {
      const routingKey = `wallet.${eventType.toLowerCase()}`;
      const message = Buffer.from(
        JSON.stringify({
          eventId,
          eventType,
          payload,
          publishedAt: new Date().toISOString(),
        }),
      );

      await this.channelWrapper.publish(
        this.EXCHANGE_NAME,
        routingKey,
        message,
      );

      this.logger.debug(`Published event ${eventId} (${eventType})`);
      return true;
    } catch (error) {
      this.logger.error(`Publish error for event ${eventId}:`, error);
      return false;
    }
  }

  /**
   * Get the channel wrapper for consuming (used by worker)
   */
  getChannelWrapper(): ChannelWrapper | null {
    return this.channelWrapper;
  }

  /**
   * Check if connected
   */
  isConnected(): boolean {
    if (!this.connection) return false;
    return this.connection.isConnected();
  }

  /**
   * Disconnect from RabbitMQ
   */
  async disconnect(): Promise<void> {
    try {
      if (this.channelWrapper) {
        await this.channelWrapper.close();
        this.channelWrapper = null;
      }
      if (this.connection) {
        await this.connection.close();
        this.connection = null;
      }
      this.logger.log('RabbitMQ disconnected');
    } catch (error) {
      this.logger.error('Error disconnecting from RabbitMQ:', error);
    }
  }
}
