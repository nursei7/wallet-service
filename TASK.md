Senior Backend Engineer Task
Event-Driven Distributed Wallet Microservice
Expected Completion Time: 2-3 days

Objective
Design and implement a production-grade event-driven distributed Wallet Microservice. The
system must handle wallet operations while maintaining data consistency, supporting
background asynchronous event-driven workflows, and providing comprehensive audit
capabilities.
Wallets are created automatically on first operation (e.g., first deposit to wallet ID "user-123"
creates it).
Important: We are not looking for authentication/authorization. Focus on core
operations, data consistency, and production-grade engineering. API endpoints must
respond synchronously (client gets immediate response), while event processing
happens asynchronously in the background.
You may use any tools, libraries, or AI assistance.
Technical Stack
● Language: Node.js & TypeScript (Strict mode)
● Database: PostgreSQL
● Message Broker: RabbitMQ, Kafka, Redis Streams, or NATS
● Framework: NestJS / Express / Fastify
● Containerization: Docker & Docker Compose (all services must be containerized)
Core API Endpoints

Method Endpoint Description
POST /wallet/:id/deposit Deposit funds
POST /wallet/:id/withdraw Withdraw funds
POST /wallet/:id/transfer Transfer funds to another wallet
GET /wallet/:id Retrieve wallet balance
GET /wallet/:id/history Retrieve operation history

System Requirements
1. Event Recording and Audit Trail
Every wallet operation must be recorded as immutable events. These records must:
● Be stored persistently (database table or dedicated event store)
● Be published to a message broker for downstream processing
● Contain complete information needed for auditing and replay
● Never be modified or deleted once created
Example event types:
• WalletCreated
• FundsDeposited
• FundsWithdrawn
• TransferInitiated
• TransferCompleted
• TransferFailed
2. Asynchronous Background Processing
Implement at least ONE background service that consumes and processes events
asynchronously. Your service must demonstrate real business logic (e.g., fraud
detection that flags rapid withdrawals, analytics that aggregates transaction volumes,
notification service that sends emails). Simply logging events is not sufficient.
Your background service must:
● Handle message delivery that may occur more than once
● Process the same message multiple times without causing duplicate side effects
● Handle errors gracefully with retry logic
● Route permanently failing messages to a dead letter queue
● Scale independently from the main API service

3. Transfer with Failure Handling
The transfer operation involves two steps that must be handled carefully:
● Debit funds from sender wallet
● Credit funds to receiver wallet
Requirements:
● If the credit step fails, the debit must be automatically reversed
● The system must track the state of multi-step operations
● Compensation logic must be able to run multiple times without causing issues
● Document your approach to coordinating these steps in DESIGN.md
4. Optimized Read and Write Paths
The system should separate concerns between operations that change data and
operations that read data:
● Write operations (deposits, withdrawals, transfers) must update balances and emit events
● Read operations (querying balance, history) should be optimized for fast retrieval
● Document any consistency trade-offs in DESIGN.md
5. Duplicate Request Handling
Clients may send the same request multiple times due to network issues or timeouts:
● The same operation request must produce the same result even if received multiple times
● Use unique request identifiers to detect duplicates
● Return the original response for duplicate requests
● Ensure duplicate detection works across multiple API instances
Core Functionality Requirements
All fundamental requirements must be met:
● Support at least 1,000 concurrent operations without failures
● Handle multiple concurrent operations on the same wallet without data corruption
● Wallet balance must never become negative under any circumstances
● Handle the scenario where User A sends money to User B while User B simultaneously sends
money to User A
● If a user with $100 attempts to withdraw $100 and transfer $100 at the same time, only one
operation must succeed
Deliverables
● Source Code: Production-grade TypeScript code submitted in a public or private Git repository.
● docker-compose.yml: Single command to start API, Database, Message Broker, and background
worker(s).
● README.md: Setup instructions, API documentation, architecture overview, and how to run tests.
● DESIGN.md: Document your key design decisions, trade-offs, and the reasoning behind your
approach.
● Tests: Comprehensive test suite that includes: transfer logic on failure, event consumer, concurrent
withdrawal, bidirectional transfer scenarios.
Good luck! We look forward to reviewing your solution.