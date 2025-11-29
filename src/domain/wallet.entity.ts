import {
  Entity,
  Column,
  PrimaryColumn,
  CreateDateColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

@Entity('wallets')
export class Wallet {
  @PrimaryColumn()
  id!: string; // User-defined ID (e.g., "user-123")

  @Column({
    type: 'bigint',
    default: 0,
    transformer: {
      // transform from DB (string) to JS (number) for easier math
      // Note: In a real banking app with massive numbers, we'd keep this as string/BigInt
      from: (value: string) => parseInt(value, 10),
      to: (value: number) => value,
    },
  })
  balance!: number;

  @Column({ default: 'USD' })
  currency!: string;

  @CreateDateColumn()
  created_at!: Date;

  @UpdateDateColumn()
  updated_at!: Date;

  // Optimistic locking version (good practice, though we will use Pessimistic locking mostly)
  @VersionColumn()
  version!: number;
}
