import {
  Injectable,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, QueryRunner } from 'typeorm';
import { Wallet } from '../domain/wallet.entity';
import { Transaction, TransactionType } from '../domain/transaction.entity';
import { OutboxEvent } from '../domain/outbox-event.entity';

// Response interfaces for type safety
export interface WalletResponse {
  id: string;
  balance: number;
  currency: string;
  created_at: Date;
  updated_at: Date;
}

export interface TransactionResponse {
  id: string;
  wallet_id: string;
  type: TransactionType;
  amount: number;
  reference_id: string | null;
  created_at: Date;
}

export interface OperationResult {
  success: boolean;
  wallet: WalletResponse;
  transaction: TransactionResponse;
}

export interface TransferResult {
  success: boolean;
  fromWallet: WalletResponse;
  toWallet: WalletResponse;
  debitTransaction: TransactionResponse;
  creditTransaction: TransactionResponse;
}

@Injectable()
export class WalletService {
  constructor(
    @InjectRepository(Wallet)
    private readonly walletRepository: Repository<Wallet>,
    @InjectRepository(Transaction)
    private readonly transactionRepository: Repository<Transaction>,
    @InjectRepository(OutboxEvent)
    private readonly outboxRepository: Repository<OutboxEvent>,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Get wallet balance (Read operation - no locking needed)
   */
  async getBalance(walletId: string): Promise<WalletResponse | null> {
    const wallet = await this.walletRepository.findOne({
      where: { id: walletId },
    });
    return wallet ? this.toWalletResponse(wallet) : null;
  }

  /**
   * Get transaction history for a wallet (Read operation - optimized)
   */
  async getHistory(
    walletId: string,
    limit: number = 50,
    offset: number = 0,
  ): Promise<TransactionResponse[]> {
    const transactions = await this.transactionRepository.find({
      where: { wallet_id: walletId },
      order: { created_at: 'DESC' },
      take: limit,
      skip: offset,
    });
    return transactions.map((tx) => this.toTransactionResponse(tx));
  }

  /**
   * Deposit funds into a wallet
   * - Creates wallet if it doesn't exist (auto-create on first operation)
   * - Uses pessimistic locking to prevent race conditions
   * - Records event in outbox for async processing
   */
  async deposit(
    walletId: string,
    amount: number,
    idempotencyKey: string,
  ): Promise<OperationResult> {
    // Check for duplicate request first (fast path)
    const existingTx = await this.checkIdempotency(idempotencyKey);
    if (existingTx) {
      const wallet = await this.walletRepository.findOneOrFail({
        where: { id: walletId },
      });
      return {
        success: true,
        wallet: this.toWalletResponse(wallet),
        transaction: this.toTransactionResponse(existingTx),
      };
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Get or create wallet with pessimistic lock
      let wallet = await this.getWalletWithLock(queryRunner, walletId);

      if (!wallet) {
        // Auto-create wallet on first operation
        wallet = queryRunner.manager.create(Wallet, {
          id: walletId,
          balance: 0,
          currency: 'USD',
        });
        await queryRunner.manager.save(wallet);

        // Record WalletCreated event
        await this.recordEvent(queryRunner, walletId, 'WalletCreated', {
          walletId,
          currency: 'USD',
          initialBalance: 0,
        });
      }

      // Update balance
      wallet.balance += amount;
      await queryRunner.manager.save(wallet);

      // Create transaction record
      const transaction = queryRunner.manager.create(Transaction, {
        wallet_id: walletId,
        type: TransactionType.DEPOSIT,
        amount,
        idempotency_key: idempotencyKey,
      });
      await queryRunner.manager.save(transaction);

      // Record FundsDeposited event
      await this.recordEvent(queryRunner, walletId, 'FundsDeposited', {
        walletId,
        amount,
        newBalance: wallet.balance,
        transactionId: transaction.id,
        idempotencyKey,
      });

      await queryRunner.commitTransaction();

      return {
        success: true,
        wallet: this.toWalletResponse(wallet),
        transaction: this.toTransactionResponse(transaction),
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();

      // Handle unique constraint violation (duplicate idempotency key)
      if (this.isUniqueConstraintError(error)) {
        throw new ConflictException(
          'Duplicate request detected. Use the same idempotency key to retrieve the original result.',
        );
      }
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Withdraw funds from a wallet
   * - Uses pessimistic locking to prevent race conditions
   * - Validates sufficient balance (prevents negative balance)
   */
  async withdraw(
    walletId: string,
    amount: number,
    idempotencyKey: string,
  ): Promise<OperationResult> {
    // Check for duplicate request first (fast path)
    const existingTx = await this.checkIdempotency(idempotencyKey);
    if (existingTx) {
      const wallet = await this.walletRepository.findOneOrFail({
        where: { id: walletId },
      });
      return {
        success: true,
        wallet: this.toWalletResponse(wallet),
        transaction: this.toTransactionResponse(existingTx),
      };
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Get wallet with pessimistic lock
      const wallet = await this.getWalletWithLock(queryRunner, walletId);

      if (!wallet) {
        throw new BadRequestException(`Wallet ${walletId} does not exist`);
      }

      // CRITICAL: Check sufficient balance
      if (wallet.balance < amount) {
        throw new BadRequestException(
          `Insufficient balance. Available: ${wallet.balance}, Requested: ${amount}`,
        );
      }

      // Update balance
      wallet.balance -= amount;
      await queryRunner.manager.save(wallet);

      // Create transaction record
      const transaction = queryRunner.manager.create(Transaction, {
        wallet_id: walletId,
        type: TransactionType.WITHDRAW,
        amount,
        idempotency_key: idempotencyKey,
      });
      await queryRunner.manager.save(transaction);

      // Record FundsWithdrawn event
      await this.recordEvent(queryRunner, walletId, 'FundsWithdrawn', {
        walletId,
        amount,
        newBalance: wallet.balance,
        transactionId: transaction.id,
        idempotencyKey,
      });

      await queryRunner.commitTransaction();

      return {
        success: true,
        wallet: this.toWalletResponse(wallet),
        transaction: this.toTransactionResponse(transaction),
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();

      if (this.isUniqueConstraintError(error)) {
        throw new ConflictException(
          'Duplicate request detected. Use the same idempotency key to retrieve the original result.',
        );
      }
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Transfer funds between wallets
   * - Uses DETERMINISTIC LOCKING ORDER to prevent deadlocks
   * - Always locks wallets in sorted order (lower ID first)
   * - Atomic operation: either both wallets update or neither
   */
  async transfer(
    fromWalletId: string,
    toWalletId: string,
    amount: number,
    idempotencyKey: string,
  ): Promise<TransferResult> {
    // Validate: cannot transfer to self
    if (fromWalletId === toWalletId) {
      throw new BadRequestException('Cannot transfer to the same wallet');
    }

    // Check for duplicate request first (fast path)
    const existingTx = await this.checkIdempotency(idempotencyKey);
    if (existingTx) {
      // Reconstruct the response from the existing transaction
      const fromWallet = await this.walletRepository.findOneOrFail({
        where: { id: fromWalletId },
      });
      const toWallet = await this.walletRepository.findOneOrFail({
        where: { id: toWalletId },
      });
      const creditTx = await this.transactionRepository.findOne({
        where: { reference_id: existingTx.id },
      });

      return {
        success: true,
        fromWallet: this.toWalletResponse(fromWallet),
        toWallet: this.toWalletResponse(toWallet),
        debitTransaction: this.toTransactionResponse(existingTx),
        creditTransaction: creditTx
          ? this.toTransactionResponse(creditTx)
          : this.toTransactionResponse(existingTx),
      };
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    let transactionHandled = false;

    try {
      // CRITICAL: Deterministic lock ordering to prevent deadlocks
      // Always lock the wallet with the "lower" ID first
      const [firstId, secondId] =
        fromWalletId < toWalletId
          ? [fromWalletId, toWalletId]
          : [toWalletId, fromWalletId];

      // Lock first wallet
      const firstWallet = await this.getWalletWithLock(queryRunner, firstId);
      // Lock second wallet
      const secondWallet = await this.getWalletWithLock(queryRunner, secondId);

      // Map back to sender and receiver
      const fromWallet = fromWalletId === firstId ? firstWallet : secondWallet;
      let toWallet = toWalletId === firstId ? firstWallet : secondWallet;

      // Auto-create receiver wallet if needed
      if (!toWallet) {
        toWallet = queryRunner.manager.create(Wallet, {
          id: toWalletId,
          balance: 0,
          currency: 'USD',
        });
        await queryRunner.manager.save(toWallet);

        await this.recordEvent(queryRunner, toWalletId, 'WalletCreated', {
          walletId: toWalletId,
          currency: 'USD',
          initialBalance: 0,
        });
      }

      // Validate sender exists
      if (!fromWallet) {
        throw new BadRequestException(
          `Sender wallet ${fromWalletId} does not exist`,
        );
      }

      // CRITICAL: Check sufficient balance
      if (fromWallet.balance < amount) {
        // Record TransferFailed event before throwing
        await this.recordEvent(queryRunner, fromWalletId, 'TransferFailed', {
          fromWalletId,
          toWalletId,
          amount,
          reason: 'Insufficient balance',
          senderBalance: fromWallet.balance,
          idempotencyKey,
        });
        await queryRunner.commitTransaction();
        transactionHandled = true;

        throw new BadRequestException(
          `Insufficient balance. Available: ${fromWallet.balance}, Requested: ${amount}`,
        );
      }

      // Record TransferInitiated event
      await this.recordEvent(queryRunner, fromWalletId, 'TransferInitiated', {
        fromWalletId,
        toWalletId,
        amount,
        idempotencyKey,
      });

      // Debit sender
      fromWallet.balance -= amount;
      await queryRunner.manager.save(fromWallet);

      // Create debit transaction (TRANSFER_OUT)
      const debitTransaction = queryRunner.manager.create(Transaction, {
        wallet_id: fromWalletId,
        type: TransactionType.TRANSFER_OUT,
        amount,
        idempotency_key: idempotencyKey,
      });
      await queryRunner.manager.save(debitTransaction);

      // Credit receiver
      toWallet.balance += amount;
      await queryRunner.manager.save(toWallet);

      // Create credit transaction (TRANSFER_IN) with reference to debit
      const creditTransaction = queryRunner.manager.create(Transaction, {
        wallet_id: toWalletId,
        type: TransactionType.TRANSFER_IN,
        amount,
        reference_id: debitTransaction.id, // Links to the debit transaction
        idempotency_key: `${idempotencyKey}_credit`, // Derived key for the credit side
      });
      await queryRunner.manager.save(creditTransaction);

      // Update debit transaction with reference to credit
      debitTransaction.reference_id = creditTransaction.id;
      await queryRunner.manager.save(debitTransaction);

      // Record TransferCompleted event
      await this.recordEvent(queryRunner, fromWalletId, 'TransferCompleted', {
        fromWalletId,
        toWalletId,
        amount,
        debitTransactionId: debitTransaction.id,
        creditTransactionId: creditTransaction.id,
        senderNewBalance: fromWallet.balance,
        receiverNewBalance: toWallet.balance,
        idempotencyKey,
      });

      await queryRunner.commitTransaction();
      transactionHandled = true;

      return {
        success: true,
        fromWallet: this.toWalletResponse(fromWallet),
        toWallet: this.toWalletResponse(toWallet),
        debitTransaction: this.toTransactionResponse(debitTransaction),
        creditTransaction: this.toTransactionResponse(creditTransaction),
      };
    } catch (error) {
      if (!transactionHandled) {
        await queryRunner.rollbackTransaction();
      }

      if (this.isUniqueConstraintError(error)) {
        throw new ConflictException(
          'Duplicate request detected. Use the same idempotency key to retrieve the original result.',
        );
      }
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  // ============ PRIVATE HELPER METHODS ============

  /**
   * Get wallet with pessimistic lock (SELECT FOR UPDATE)
   * This is the core locking mechanism that prevents race conditions
   */
  private async getWalletWithLock(
    queryRunner: QueryRunner,
    walletId: string,
  ): Promise<Wallet | null> {
    const result = await queryRunner.manager
      .createQueryBuilder(Wallet, 'wallet')
      .setLock('pessimistic_write') // This generates SELECT ... FOR UPDATE
      .where('wallet.id = :id', { id: walletId })
      .getOne();

    return result;
  }

  /**
   * Check if a transaction with this idempotency key already exists
   */
  private async checkIdempotency(
    idempotencyKey: string,
  ): Promise<Transaction | null> {
    return this.transactionRepository.findOne({
      where: { idempotency_key: idempotencyKey },
    });
  }

  /**
   * Record an event in the outbox table (Transactional Outbox Pattern)
   * This ensures events are stored atomically with the business transaction
   */
  private async recordEvent(
    queryRunner: QueryRunner,
    aggregateId: string,
    type: string,
    payload: object,
  ): Promise<void> {
    const event = queryRunner.manager.create(OutboxEvent, {
      aggregate_id: aggregateId,
      type,
      payload,
      published: false,
    });
    await queryRunner.manager.save(event);
  }

  /**
   * Check if error is a unique constraint violation
   */
  private isUniqueConstraintError(error: unknown): boolean {
    // PostgreSQL unique constraint violation code is 23505
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code: string }).code === '23505'
    );
  }

  /**
   * Transform Wallet entity to response format
   */
  private toWalletResponse(wallet: Wallet): WalletResponse {
    return {
      id: wallet.id,
      balance: wallet.balance,
      currency: wallet.currency,
      created_at: wallet.created_at,
      updated_at: wallet.updated_at,
    };
  }

  /**
   * Transform Transaction entity to response format
   */
  private toTransactionResponse(transaction: Transaction): TransactionResponse {
    return {
      id: transaction.id,
      wallet_id: transaction.wallet_id,
      type: transaction.type,
      amount: transaction.amount,
      reference_id: transaction.reference_id,
      created_at: transaction.created_at,
    };
  }
}
