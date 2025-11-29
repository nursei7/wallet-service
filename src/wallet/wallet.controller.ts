import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  NotFoundException,
  ParseIntPipe,
  DefaultValuePipe,
  UseInterceptors,
} from '@nestjs/common';
import { WalletService } from './wallet.service';
import { DepositDto, WithdrawDto, TransferDto } from './dto';
import { IdempotencyInterceptor } from '../common/interceptors';

@Controller('wallet')
@UseInterceptors(IdempotencyInterceptor) // Apply to all routes, interceptor only acts on POST
export class WalletController {
  constructor(private readonly walletService: WalletService) {}

  /**
   * GET /wallet/:id
   * Retrieve wallet balance and details
   */
  @Get(':id')
  async getWallet(@Param('id') id: string) {
    const wallet = await this.walletService.getBalance(id);

    if (!wallet) {
      throw new NotFoundException(`Wallet ${id} not found`);
    }

    return {
      success: true,
      data: wallet,
    };
  }

  /**
   * GET /wallet/:id/history
   * Retrieve operation history for a wallet
   */
  @Get(':id/history')
  async getHistory(
    @Param('id') id: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ) {
    // Validate limit
    const safeLimit = Math.min(limit, 100); // Cap at 100 for performance

    const transactions = await this.walletService.getHistory(
      id,
      safeLimit,
      offset,
    );

    return {
      success: true,
      data: {
        walletId: id,
        transactions,
        pagination: {
          limit: safeLimit,
          offset,
          count: transactions.length,
        },
      },
    };
  }

  /**
   * POST /wallet/:id/deposit
   * Deposit funds into a wallet
   * Creates the wallet automatically if it doesn't exist
   *
   * Idempotency: Provide X-Idempotency-Key header OR idempotencyKey in body
   */
  @Post(':id/deposit')
  @HttpCode(HttpStatus.OK)
  async deposit(@Param('id') id: string, @Body() depositDto: DepositDto) {
    // idempotencyKey is guaranteed by interceptor
    const result = await this.walletService.deposit(
      id,
      depositDto.amount,
      depositDto.idempotencyKey!,
    );

    return {
      success: true,
      message: 'Deposit successful',
      data: {
        wallet: result.wallet,
        transaction: result.transaction,
      },
    };
  }

  /**
   * POST /wallet/:id/withdraw
   * Withdraw funds from a wallet
   *
   * Idempotency: Provide X-Idempotency-Key header OR idempotencyKey in body
   */
  @Post(':id/withdraw')
  @HttpCode(HttpStatus.OK)
  async withdraw(@Param('id') id: string, @Body() withdrawDto: WithdrawDto) {
    // idempotencyKey is guaranteed by interceptor
    const result = await this.walletService.withdraw(
      id,
      withdrawDto.amount,
      withdrawDto.idempotencyKey!,
    );

    return {
      success: true,
      message: 'Withdrawal successful',
      data: {
        wallet: result.wallet,
        transaction: result.transaction,
      },
    };
  }

  /**
   * POST /wallet/:id/transfer
   * Transfer funds to another wallet
   *
   * Idempotency: Provide X-Idempotency-Key header OR idempotencyKey in body
   */
  @Post(':id/transfer')
  @HttpCode(HttpStatus.OK)
  async transfer(@Param('id') id: string, @Body() transferDto: TransferDto) {
    // idempotencyKey is guaranteed by interceptor
    const result = await this.walletService.transfer(
      id, // fromWalletId
      transferDto.toWalletId,
      transferDto.amount,
      transferDto.idempotencyKey!,
    );

    return {
      success: true,
      message: 'Transfer successful',
      data: {
        fromWallet: result.fromWallet,
        toWallet: result.toWallet,
        debitTransaction: result.debitTransaction,
        creditTransaction: result.creditTransaction,
      },
    };
  }
}
