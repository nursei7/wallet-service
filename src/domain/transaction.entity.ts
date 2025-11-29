import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

export enum TransactionType {
  DEPOSIT = 'DEPOSIT',
  WITHDRAW = 'WITHDRAW',
  TRANSFER_IN = 'TRANSFER_IN', // Credit side of transfer (receiver)
  TRANSFER_OUT = 'TRANSFER_OUT', // Debit side of transfer (sender)
}

@Entity('transactions')
export class Transaction {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index() // Index for faster lookups by wallet
  @Column()
  wallet_id!: string;

  @Column({ type: 'enum', enum: TransactionType })
  type!: TransactionType;

  @Column({
    type: 'bigint',
    transformer: {
      from: (value: string) => parseInt(value, 10),
      to: (value: number) => value,
    },
  })
  amount!: number;

  @Column({ nullable: true })
  reference_id!: string; // If this is a transfer, points to the other wallet's transaction ID

  @Index({ unique: true }) // CRITICAL: Ensures we never process the same request twice
  @Column()
  idempotency_key!: string;

  @CreateDateColumn()
  created_at!: Date;
}
