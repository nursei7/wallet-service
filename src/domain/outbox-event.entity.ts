import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

@Entity('outbox_events')
export class OutboxEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  aggregate_id!: string; // The Wallet ID related to this event

  @Column()
  type!: string; // e.g., 'WalletCreated', 'FundsDeposited'

  @Column('jsonb')
  payload!: object; // The full data needed for the event

  @Index() // Index for the worker to find unprocessed events fast
  @Column({ default: false })
  published!: boolean;

  @CreateDateColumn()
  created_at!: Date;
}
