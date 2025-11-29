# Design Document: Event-Driven Distributed Wallet Microservice

## 1. Executive Summary

This document describes the architectural decisions, trade-offs, and reasoning behind the implementation of a production-grade event-driven distributed wallet microservice.

**Key Goals:**
- Data consistency (ACID transactions, no negative balances)
- High concurrency (1,000+ concurrent operations)
- Event-driven architecture with audit trail
- Idempotent operations for duplicate request handling
- Background processing with fraud detection

---

## 2. High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                         Client Applications                          │
└───────────────────────────────┬─────────────────────────────────────┘
                                │ REST API
                                ▼
┌─────────────────────────────────────────────────────────────────────┐
│                      NestJS Application                              │
│  ┌────────────┐  ┌────────────┐  ┌────────────┐  ┌────────────────┐ │
│  │  Wallet    │  │ Idempotency│  │  Outbox    │  │ Fraud Detection│ │
│  │ Controller │──│ Interceptor│  │  Relay     │  │    Worker      │ │
│  └─────┬──────┘  └────────────┘  └──────┬─────┘  └───────┬────────┘ │
│        │                                │                │         │
│  ┌─────▼──────┐                         │                │         │
│  │  Wallet    │                         │                │         │
│  │  Service   │                         │                │         │
│  └─────┬──────┘                         │                │         │
└────────┼────────────────────────────────┼────────────────┼─────────┘
         │                                │                │
    ┌────▼────┐                    ┌──────▼──────┐  ┌──────▼──────┐
    │PostgreSQL│                   │  RabbitMQ   │──│   Consumer  │
    │   DB     │                   │   Broker    │  │             │
    └──────────┘                   └─────────────┘  └─────────────┘
```

---

## 3. Key Design Decisions

### 3.1 Database Design

**Decision:** Store balance in cents as `BigInt` (integer)

**Rationale:**
- Avoids floating-point precision errors common with decimal arithmetic
- `$10.50` is stored as `1050` cents
- Simpler arithmetic operations without rounding issues
- Industry standard for financial systems

**Schema:**
```sql
-- wallets: Core wallet table
CREATE TABLE wallets (
  id VARCHAR PRIMARY KEY,        -- User-defined (e.g., "user-123")
  balance BIGINT DEFAULT 0,      -- Balance in cents
  currency VARCHAR DEFAULT 'USD',
  version INTEGER,               -- For optimistic locking
  created_at TIMESTAMP,
  updated_at TIMESTAMP
);

-- transactions: Immutable ledger
CREATE TABLE transactions (
  id UUID PRIMARY KEY,
  wallet_id VARCHAR NOT NULL,
  type ENUM('DEPOSIT','WITHDRAW','TRANSFER_IN','TRANSFER_OUT'),
  amount BIGINT NOT NULL,
  reference_id VARCHAR,          -- Links transfer pairs
  idempotency_key VARCHAR UNIQUE,-- Critical for duplicate detection
  created_at TIMESTAMP
);

-- outbox_events: Transactional Outbox pattern
CREATE TABLE outbox_events (
  id UUID PRIMARY KEY,
  aggregate_id VARCHAR,          -- Wallet ID
  type VARCHAR,                  -- Event type
  payload JSONB,                 -- Event data
  published BOOLEAN DEFAULT false,
  created_at TIMESTAMP
);
```

### 3.2 Concurrency Control Strategy

**Decision:** Pessimistic Locking with Deterministic Ordering

**Rationale:**
Financial systems require strict consistency. We use `SELECT ... FOR UPDATE` to lock wallet rows during modifications.

**Single Wallet Operations (Deposit/Withdraw):**
```sql
-- Lock the wallet row before modification
SELECT * FROM wallets WHERE id = $1 FOR UPDATE;
-- Check balance, update, commit
```

**Transfer Operations (Deadlock Prevention):**
```typescript
// CRITICAL: Always lock in deterministic order
const [firstId, secondId] = fromWalletId < toWalletId 
  ? [fromWalletId, toWalletId] 
  : [toWalletId, fromWalletId];

// Lock first wallet, then second
await lockWallet(queryRunner, firstId);
await lockWallet(queryRunner, secondId);
```

**Why not Optimistic Locking?**
- High retry rates under contention
- Not suitable for financial operations where every request matters
- Pessimistic locking queues requests, ensuring all succeed eventually

### 3.3 Transfer Failure Handling

**Decision:** ACID Transactions with Automatic Rollback

**Rationale:**
The task requires: "If the credit step fails, the debit must be automatically reversed."

Our implementation uses a single database transaction:
```typescript
const queryRunner = dataSource.createQueryRunner();
await queryRunner.startTransaction();

try {
  // 1. Lock both wallets (deterministic order)
  // 2. Validate sender balance
  // 3. Debit sender
  // 4. Credit receiver
  // 5. Create transaction records
  // 6. Record events
  await queryRunner.commitTransaction();
} catch (error) {
  // AUTOMATIC ROLLBACK - no partial state
  await queryRunner.rollbackTransaction();
  throw error;
}
```

**Alternative Considered: Saga Pattern**
- Would use eventual consistency
- Requires explicit compensation logic
- More complex for internal transfers
- **Rejected** because the API must respond synchronously with final state

### 3.4 Event System: Transactional Outbox Pattern

**Decision:** Store events in database, then relay to message broker

**The Problem (Dual-Write):**
```
1. Update wallet balance in DB ✓
2. Publish event to RabbitMQ ✗ (crashes before publish)
Result: Inconsistent state - balance updated but no event
```

**The Solution (Outbox Pattern):**
```
1. In single transaction:
   - Update wallet balance
   - Insert event into outbox_events table
2. Commit transaction (atomic)
3. Separate process polls outbox, publishes to RabbitMQ
4. Mark event as published
```

**Benefits:**
- Guaranteed at-least-once delivery
- Events never lost even if RabbitMQ is down
- Maintains ordering within an aggregate

**Trade-off:**
- Slight delay in event publishing (polling interval: 1 second)
- For massive scale, would use CDC (Debezium) instead of polling

### 3.5 Idempotency Implementation

**Decision:** Database-enforced + Response Caching

**Two Layers of Protection:**

1. **Database Layer:**
   ```sql
   -- Unique constraint on idempotency_key
   CREATE UNIQUE INDEX ON transactions(idempotency_key);
   ```

2. **Application Layer:**
   ```typescript
   // IdempotencyInterceptor caches responses
   const cached = this.responseCache.get(idempotencyKey);
   if (cached) return cached;
   ```

**Client Usage:**
```bash
# Header (preferred, industry standard)
curl -H "X-Idempotency-Key: unique-123" ...

# Or in body
curl -d '{"amount": 100, "idempotencyKey": "unique-123"}' ...
```

### 3.6 Read/Write Path Optimization

**Write Path (Deposit, Withdraw, Transfer):**
- Uses pessimistic locking
- Full ACID transaction
- Records events in outbox

**Read Path (Get Balance, Get History):**
- No locking required
- Direct SELECT queries
- Indexed for performance

**Trade-off:**
- Reads may see slightly stale data during concurrent writes
- Acceptable for wallet balance queries
- For real-time balance, would need read-after-write consistency

---

## 4. Background Processing: Fraud Detection

### Architecture
```
outbox_events → Outbox Relay → RabbitMQ → Fraud Detection Worker
                (polls DB)      (queue)     (consumes events)
```

### Fraud Detection Rules

1. **Large Transfers:** Flag transfers > $1,000
2. **Rapid Withdrawals:** Flag > 5 withdrawals in 1 minute

### Reliability Features

| Feature | Implementation |
|---------|----------------|
| At-least-once delivery | RabbitMQ persistent messages |
| Idempotent processing | Check event_id before creating alert |
| Manual acknowledgment | Only ACK after successful processing |
| Dead Letter Queue | Failed messages route to DLQ after 3 retries |
| Graceful shutdown | Cancel consumer on module destroy |

---

## 5. Technology Choices

| Technology | Choice | Reasoning |
|------------|--------|-----------|
| Framework | NestJS | Modular, TypeScript-first, great DI |
| Database | PostgreSQL | ACID transactions, row-level locking |
| Message Broker | RabbitMQ | Reliable delivery, management UI |
| ORM | TypeORM | Explicit transaction control with QueryRunner |
| Validation | class-validator | Declarative DTOs |

**Why TypeORM over Prisma?**
- Better control over raw SQL transactions
- `SELECT FOR UPDATE` support via QueryBuilder
- Explicit QueryRunner for transaction management

---

## 6. Security Considerations

1. **Non-root Docker user** - Container runs as `nestjs` user
2. **Input validation** - All DTOs validated with class-validator
3. **SQL injection prevention** - TypeORM parameterized queries
4. **No negative balances** - Checked before every debit operation

---

## 7. Scalability Path

Current implementation is designed for vertical scaling. For horizontal scaling:

| Concern | Current | Horizontal Scale |
|---------|---------|------------------|
| Idempotency cache | In-memory | Redis |
| Outbox polling | Single instance | CDC with Debezium |
| Worker | Co-located | Separate service |
| Database | Single instance | Read replicas |

---

## 8. Monitoring Recommendations

For production deployment:
- **Metrics:** Prometheus + Grafana
- **Logging:** Structured JSON logs → ELK Stack
- **Tracing:** OpenTelemetry
- **Alerts:** Transaction failure rate, queue depth, fraud alerts

---

## 9. Conclusion

This implementation prioritizes:
1. **Data Consistency** - ACID transactions, pessimistic locking
2. **Reliability** - Transactional outbox, idempotency
3. **Auditability** - Immutable event log
4. **Maintainability** - Clean architecture, comprehensive tests

The trade-offs made favor consistency over availability, which is appropriate for a financial system where every transaction must be correct.

