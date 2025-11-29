import {
  IsNumber,
  IsPositive,
  IsString,
  IsNotEmpty,
  IsOptional,
} from 'class-validator';

export class TransferDto {
  @IsString()
  @IsNotEmpty({ message: 'Target wallet ID is required' })
  toWalletId!: string;

  @IsNumber()
  @IsPositive({ message: 'Amount must be a positive number' })
  amount!: number; // Amount in cents (e.g., 1000 = $10.00)

  @IsString()
  @IsOptional() // Optional in body - can come from X-Idempotency-Key header
  idempotencyKey?: string;
}
