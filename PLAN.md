Here is the Master Design Document & Implementation Plan.
1. Executive Summary & Architecture Strategy
To meet the requirement of a synchronous API with asynchronous event processing while guaranteeing data consistency, we cannot rely solely on "fire-and-forget" event publishing. If the database updates but the message broker fails, we lose data integrity.
The Solution: The Transactional Outbox Pattern.
We will treat the database as the single source of truth. Every state change (Wallet Update) and its corresponding Event (Audit Log) will be written to PostgreSQL in the same atomic transaction. A separate process (Message Relay) will read the events and push them to RabbitMQ.
High-Level Architecture
API Service (NestJS): Handles HTTP requests, enforces business rules, manages DB transactions.
Database (PostgreSQL): Stores Wallets, Ledger (Transactions), and Outbox (Events).
Message Broker (RabbitMQ): Decouples the API from background workers.
Worker Service (NestJS): Consumes events for the "Fraud Detection" logic.
2. Detailed Technical Design
2.1 Database Schema (PostgreSQL)
We need a normalized schema optimized for locking and consistency.
1. wallets
id (String/UUID): Primary Key.
balance (Decimal/BigInt): Crucial: We will store this as an integer (cents) to avoid floating-point math errors.
currency (String): Default 'USD'.
created_at (Timestamp).
updated_at (Timestamp).
version (Int): For Optimistic Locking (optional, but good for read-heavy).
2. transactions (The Ledger)
id (UUID): PK.
wallet_id (FK): The wallet affected.
type: ENUM ('DEPOSIT', 'WITHDRAW', 'TRANSFER_IN', 'TRANSFER_OUT').
amount: Integer (cents).
reference_id (String): For transfers, points to the related transaction.
idempotency_key (String, Unique): To handle duplicate requests.
created_at: Timestamp.
3. outbox_events (The Audit & Event Store)
id (UUID): PK.
aggregate_id: The Wallet ID.
type: ENUM ('WalletCreated', 'FundsDeposited', 'TransferInitiated', etc.).
payload: JSONB (Complete state snapshot or delta).
created_at: Timestamp.
published: Boolean (Index this for the relay worker).
2.2 Concurrency & Locking Strategy (The "Core" Requirement)
The prompt asks to handle 1,000 concurrent ops and prevent negative balances.
Strategy: Pessimistic Locking with Deterministic Ordering.
Single Wallet Ops (Deposit/Withdraw):
Inside a transaction, we execute:
SELECT * FROM wallets WHERE id = $1 FOR UPDATE;
This locks the row. No other transaction can modify this wallet until the current one commits or rolls back.
Transfer Ops (A -> B):
To prevent Deadlocks (where A sends to B, and B sends to A simultaneously), we must lock resources in a deterministic order.
Logic: Sort Wallet IDs. Always lock the "lower" ID first, then the "higher" ID.
Example: Transfer A to B. Lock A, then Lock B. Transfer B to A. Lock A, then Lock B.
Result: One transaction waits; no deadlock occurs.
2.3 Idempotency (Duplicate Request Handling)
We will implement an Idempotency Interceptor/Middleware.
Client sends header X-Idempotency-Key.
Service checks if a transaction with this key already exists.
If yes -> Return the saved result immediately (do not re-process).
If no -> Proceed.
Constraint: The idempotency_key in the database ensures DB-level uniqueness.
3. Component Design
3.1 API Service (The "Write" Path)
Framework: NestJS (Modules: WalletModule, CommonModule).
Validation: class-validator (DTOs).
Transfer Logic (ACID):
Start Transaction.
Sort & Lock Sender and Receiver rows.
Check Sender Balance >= Amount.
Update Sender Balance (Decrement).
Update Receiver Balance (Increment).
Insert Ledger Record for Sender.
Insert Ledger Record for Receiver.
Insert TransferCompleted Event to outbox_events.
Commit.
3.2 The Message Relay (The "Event" Path)
A scheduled task (NestJS Cron) or a recursive poller.
Query outbox_events where published = false LIMIT 50.
Push to RabbitMQ Exchange.
Update outbox_events set published = true.
Note: In a massive scale system, we'd use Debezium (CDC), but for this task, a Poller is production-grade enough and easier to dockerize.
3.3 Background Worker (Fraud Detection)
Role: Consumer.
Logic:
Listen to FundsWithdrawn and TransferCompleted.
Keep a rolling window of operations in Redis (or a separate DB table fraud_checks).
Rule: "If > 5 withdrawals in 1 minute, flag wallet."
Action: Log a warning (or in a real system, freeze wallet).
Reliability:
Ack Mode: Manual ACK only after processing.
Retry: RabbitMQ DLX (Dead Letter Exchange). If processing fails 3 times, move to DLQ.
4. Implementation Plan (Roadmap)
I will execute this in phases to ensure the "Core" is solid before adding bells and whistles.
Phase 1: Foundation (Hours 0-2)
Initialize NestJS Monorepo (or standard structure).
Setup Docker Compose (Postgres, RabbitMQ).
Configure TypeORM/Prisma (I will use TypeORM for explicit transaction control).
Create Database Migrations (Wallets, Transactions, Outbox).
Phase 2: Core Domain & Concurrency (Hours 2-6)
Implement WalletRepository and TransactionManager.
Implement Deposit and Withdraw with SELECT FOR UPDATE.
Implement Transfer with Deterministic Locking (Deadlock prevention).
Unit Tests for logic constraints (Negative balance check).
Phase 3: Idempotency & API (Hours 6-10)
Implement IdempotencyGuard.
Build REST Controllers (POST /deposit, etc.).
Ensure Strict Mode Typescript usage.
Optimized "Read" endpoints (simple SELECTs, no locking needed).
Phase 4: Event System (Hours 10-14)
Implement the Outbox Pattern logic (saving events within the domain transaction).
Implement the OutboxRelayService (Poller).
Setup RabbitMQ Publisher.
Phase 5: Background Worker (Hours 14-16)
Create a separate module/service for the Worker.
Implement FraudDetectionProcessor.
Implement Retry/DLQ configuration in RabbitMQ.
Phase 6: Testing & Deliverables (Hours 16-20)
Integration Tests: Spin up Docker, run concurrent requests (using Promise.all in Jest or a script).
Documentation: DESIGN.md, README.md.
Final Review: Code style, comments, linting.
5. Key Design Decisions & Trade-offs (For DESIGN.md)
Why ACID over Sagas for Transfer?
Decision: Internal transfers (within the same system) are handled in one DB transaction.
Reason: The requirements demand a synchronous API response. Sagas are asynchronous (eventually consistent). Using ACID guarantees immediate consistency and simplifies the complexity significantly while satisfying the "Compensation" requirement via DB Rollback.
Why Outbox Pattern?
Decision: Store events in DB first, then publish.
Reason: Dual-write problem. If we write to DB and then crash before publishing to RabbitMQ, the system is inconsistent. The Outbox guarantees at-least-once delivery.
Why Pessimistic Locking?
Decision: SELECT ... FOR UPDATE.
Reason: Money handling requires strict consistency. Optimistic locking (versioning) causes high failure rates under high concurrency (retries needed). Pessimistic locking queues requests, which is preferred for a wallet system.