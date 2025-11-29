import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

export enum FraudAlertStatus {
  ACTIVE = 'ACTIVE',
  RESOLVED = 'RESOLVED',
  FALSE_POSITIVE = 'FALSE_POSITIVE',
}

export enum FraudAlertType {
  RAPID_WITHDRAWALS = 'RAPID_WITHDRAWALS', // > 5 withdrawals in 1 minute
  LARGE_TRANSFER = 'LARGE_TRANSFER', // Single transfer > threshold
  SUSPICIOUS_PATTERN = 'SUSPICIOUS_PATTERN', // Other patterns
}

@Entity('fraud_alerts')
export class FraudAlert {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column()
  wallet_id!: string;

  @Column({ type: 'enum', enum: FraudAlertType })
  type!: FraudAlertType;

  @Column({
    type: 'enum',
    enum: FraudAlertStatus,
    default: FraudAlertStatus.ACTIVE,
  })
  status!: FraudAlertStatus;

  @Column('text')
  description!: string;

  @Column('jsonb')
  metadata!: object; // Additional context (transaction IDs, amounts, etc.)

  @Column({ nullable: true })
  event_id!: string; // The event that triggered this alert (for idempotency)

  @CreateDateColumn()
  created_at!: Date;

  @Column({ nullable: true })
  resolved_at!: Date;
}
