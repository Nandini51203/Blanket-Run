# Testing Guide

Blanket Run uses Node.js's built-in test runner (`node --test`) paired with an in-memory `LocalDynamoDocumentClient` that implements DynamoDB `ConditionExpression`, `UpdateExpression`, `QueryCommand`, GSIs, and ACID `TransactWriteItems` without making any live AWS API calls.

## Running Backend Tests

```bash
npm --prefix backend test
```

## Test Coverage

### 1. Concurrency & Idempotency (`backend/tests/concurrency.test.js`)
- **Simultaneous Claim Race**: Simulates Volunteer A and Volunteer B firing `POST /api/v1/claims` concurrently (`Promise.all`) for the same bundle (`bnd_blankets_10`). Verifies exactly one receives `201 Created`, the second receives `409 Conflict`, bundle status becomes `Reserved`, and requirement `quantityRemaining` drops only once.
- **Idempotent Retry Handling**: Verifies repeated requests with the same `Idempotency-Key` return `200 OK` with `idempotentReplay: true` and the original `claimId`.
- **Requirement Capacity Race**: Simulates two volunteers claiming two different 7-unit bundles against a 10-unit requirement concurrently. Verifies only one succeeds (`201`) and the second is rejected (`409`) so requirement capacity never goes negative.

### 2. Core Workflows & RBAC (`backend/tests/blanketRun.test.js`)
- **Role Authorization**: Blocks `admin` self-registration and rejects unauthorized cross-role API calls (`403 Forbidden`).
- **Inventory & Bundles**: Donation intake, atomic bundle deduction, insufficient-stock rejection (`400`), and damaged-item deduction.
- **Requirement Edits & Cancellation**: Rejects reducing `quantityRequested` below committed (`claimed + fulfilled`) items, allows safe increases, and verifies requirement cancellation releases unpicked claims back to `Available`.
- **Lifecycle & Invalid Transitions**: Verifies handover -> pickup -> delivery -> shelter verification, and rejects out-of-order transitions (`409 Conflict`).

### 3. Demo vs Production Mode & Admin Bootstrap (`backend/tests/modesAndBootstrap.test.js`)
- **Demo Mode Isolation**: Confirms `POST /api/v1/auth/demo-login` and `seedDatabase()` succeed in `APP_MODE=demo` (`DB_ADAPTER=local`).
- **Production Mode Guards**:
  - Confirms `APP_MODE=production` rejects `DB_ADAPTER=local` and weak/missing `JWT_SECRET` at startup.
  - Confirms `POST /api/v1/auth/demo-login` returns `403 Forbidden` in `APP_MODE=production`.
  - Confirms `seedDatabase()` refuses to run in `APP_MODE=production` or with `DB_ADAPTER=aws`.
  - Confirms `APP_MODE=production` starts with empty database records and zero fallback to demo data.
  - Confirms new collection points and shelters created via registration in `APP_MODE=production` start in `Pending` approval status and are blocked from operational donations/requirements until approved by an admin.
- **First-Admin Bootstrap & Security**:
  - Confirms `admin` self-registration remains blocked (`400` / `403`).
  - Confirms `bootstrapFirstAdmin()` creates the first admin with `scrypt` password hashing.
  - Confirms a second call to `bootstrapFirstAdmin()` is rejected (`409 Conflict`).
  - Confirms normal volunteer/hub/shelter registration, login, and password rotation remain functional in `APP_MODE=production`.
