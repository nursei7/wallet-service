# 💰 Wallet Microservice

A production-grade event-driven distributed wallet microservice built with NestJS, PostgreSQL, and RabbitMQ.

## 🏗️ Architecture Overview

```
┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│   REST API   │────▶│  PostgreSQL  │────▶│  RabbitMQ    │
│   (NestJS)   │     │   (Wallets)  │     │   (Events)   │
└──────────────┘     └──────────────┘     └──────┬───────┘
                                                  │
                                          ┌───────▼───────┐
                                          │    Fraud      │
                                          │   Detection   │
                                          │    Worker     │
                                          └───────────────┘
```

### Key Features

- ✅ **ACID Transactions** - Consistent wallet operations
- ✅ **Pessimistic Locking** - Handles 1,000+ concurrent operations
- ✅ **Idempotency** - Duplicate request protection via `X-Idempotency-Key`
- ✅ **Event Sourcing** - Transactional Outbox pattern
- ✅ **Fraud Detection** - Real-time large transfer alerts
- ✅ **Auto-create Wallets** - Wallets created on first operation
- ✅ **Deadlock Prevention** - Deterministic lock ordering for transfers

---

## 🚀 Quick Start

### Prerequisites

- Docker & Docker Compose
- Node.js 20+ (for local development)

### Option 1: Docker Compose (Recommended)

```bash
# Start all services
docker compose up -d

# View logs
docker compose logs -f app

# Stop services
docker compose down
```

The API will be available at `http://localhost:3000`

### Option 2: Local Development

```bash
# 1. Start infrastructure
docker compose up -d postgres rabbitmq

# 2. Create .env file
cat > .env << EOF
DB_HOST=localhost
DB_PORT=5433
DB_USERNAME=wallet_user
DB_PASSWORD=wallet_password
DB_NAME=wallet_db
RABBITMQ_URL=amqp://guest:guest@localhost:5672
PORT=3000
EOF

# 3. Install dependencies
npm install

# 4. Start in development mode
npm run start:dev
```

---

## 📡 API Reference

### Base URL
```
http://localhost:3000
```

### Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/wallet/:id` | Get wallet balance |
| `GET` | `/wallet/:id/history` | Get transaction history |
| `POST` | `/wallet/:id/deposit` | Deposit funds |
| `POST` | `/wallet/:id/withdraw` | Withdraw funds |
| `POST` | `/wallet/:id/transfer` | Transfer to another wallet |

### Authentication

No authentication required (as per task requirements).

### Idempotency

All `POST` requests require an idempotency key:

```bash
# Via header (recommended)
curl -H "X-Idempotency-Key: unique-key-123" ...

# Or via body
curl -d '{"amount": 1000, "idempotencyKey": "unique-key-123"}' ...
```

---

## 📝 API Examples

### Create Wallet & Deposit

```bash
curl -X POST http://localhost:3000/wallet/user-123/deposit \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: deposit-001" \
  -d '{"amount": 10000}'
```

Response:
```json
{
  "success": true,
  "message": "Deposit successful",
  "data": {
    "wallet": {
      "id": "user-123",
      "balance": 10000,
      "currency": "USD"
    },
    "transaction": {
      "id": "uuid",
      "type": "DEPOSIT",
      "amount": 10000
    }
  }
}
```

### Get Balance

```bash
curl http://localhost:3000/wallet/user-123
```

Response:
```json
{
  "success": true,
  "data": {
    "id": "user-123",
    "balance": 10000,
    "currency": "USD"
  }
}
```

### Withdraw Funds

```bash
curl -X POST http://localhost:3000/wallet/user-123/withdraw \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: withdraw-001" \
  -d '{"amount": 3000}'
```

### Transfer Funds

```bash
curl -X POST http://localhost:3000/wallet/user-123/transfer \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: transfer-001" \
  -d '{"toWalletId": "user-456", "amount": 5000}'
```

### Get Transaction History

```bash
curl "http://localhost:3000/wallet/user-123/history?limit=10&offset=0"
```

---

## 🧪 Testing

### Run All Tests

```bash
# Unit tests
npm test

# E2E tests (requires running PostgreSQL and RabbitMQ)
npm run test:e2e

# Coverage
npm run test:cov
```

### Test Scenarios Covered

1. **Concurrent Operations** - Multiple simultaneous deposits/withdrawals
2. **Concurrent Withdrawal + Transfer** - Only one succeeds when competing for same funds
3. **Bidirectional Transfers** - A→B and B→A simultaneously (no deadlocks)
4. **Idempotency** - Duplicate requests return same result
5. **Transfer Failure** - Rollback on insufficient funds
6. **Fraud Detection** - Large transfer alerts

---

## 🔧 Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Application port |
| `DB_HOST` | `localhost` | PostgreSQL host |
| `DB_PORT` | `5432` | PostgreSQL port |
| `DB_USERNAME` | `wallet_user` | Database user |
| `DB_PASSWORD` | `wallet_password` | Database password |
| `DB_NAME` | `wallet_db` | Database name |
| `RABBITMQ_URL` | `amqp://guest:guest@localhost:5672` | RabbitMQ URL |

---

## 📊 Monitoring

### RabbitMQ Management

Access the RabbitMQ management UI at `http://localhost:15672`
- Username: `guest`
- Password: `guest`

### Database

Connect to PostgreSQL:
```bash
psql -h localhost -p 5433 -U wallet_user -d wallet_db
```

### Check Fraud Alerts

```sql
SELECT * FROM fraud_alerts ORDER BY created_at DESC;
```

### Check Event Outbox

```sql
SELECT * FROM outbox_events WHERE published = false;
```

---

## 📁 Project Structure

```
wallet-service/
├── src/
│   ├── domain/              # Entity definitions
│   │   ├── wallet.entity.ts
│   │   ├── transaction.entity.ts
│   │   ├── outbox-event.entity.ts
│   │   └── fraud-alert.entity.ts
│   ├── wallet/              # Wallet module
│   │   ├── wallet.module.ts
│   │   ├── wallet.controller.ts
│   │   ├── wallet.service.ts
│   │   └── dto/
│   ├── outbox/              # Event publishing
│   │   ├── outbox.module.ts
│   │   ├── outbox-relay.service.ts
│   │   └── rabbitmq.service.ts
│   ├── worker/              # Background processing
│   │   ├── worker.module.ts
│   │   └── fraud-detection.service.ts
│   ├── common/              # Shared utilities
│   │   └── interceptors/
│   ├── app.module.ts
│   └── main.ts
├── test/                    # E2E tests
├── docker-compose.yml
├── Dockerfile
├── DESIGN.md               # Architecture decisions
└── README.md
```

---

## 🔐 Security Notes

- All amounts are stored in **cents** (integer) to avoid floating-point errors
- Balance can **never go negative** (enforced at service layer)
- Idempotency keys prevent duplicate transactions
- Database transactions ensure ACID compliance

---

## 📚 Additional Documentation

- [DESIGN.md](./DESIGN.md) - Detailed architecture and design decisions
- [TASK.md](./TASK.md) - Original task requirements

---

## 🛠️ Development

### Linting

```bash
npm run lint
```

### Building

```bash
npm run build
```

### Running Production Build

```bash
npm run start:prod
```
