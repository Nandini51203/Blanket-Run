# Database Design — Amazon DynamoDB Single-Table Schema

Blanket Run uses a single DynamoDB table (`BlanketRunTable`) with a composite primary key (`PK`, `SK`) and three Global Secondary Indexes (`GSI1`, `GSI2`, `GSI3`) so every normal access pattern uses an O(1) `GetItem` or bounded `Query` — **never a full-table `Scan`**.

## Keys & Indexes

| Key / Index | Partition Key | Sort Key | Purpose |
|---|---|---|---|
| Base Table | `PK` (S) | `SK` (S) | Primary entity lookup & conditional transactions |
| `GSI1` | `GSI1PK` (S) | `GSI1SK` (S) | Entity listings, status-filtered bundles/requirements, notifications, audit feed |
| `GSI2` | `GSI2PK` (S) | `GSI2SK` (S) | Relationships by Collection Point, Shelter, Volunteer, Manager, or Actor |
| `GSI3` | `GSI3PK` (S) | `GSI3SK` (S) | All bundles/requirements listing, claims by requirement, deliveries by volunteer |

## Entity Key Patterns

| Entity | `PK` | `SK` | `GSI1` | `GSI2` | `GSI3` |
|---|---|---|---|---|---|
| User | `USER#<userId>` | `PROFILE` | `ENTITY#USER` / `<ts>#<userId>` | — | — |
| Email Lock | `EMAIL#<email>` | `USER` | — | — | — |
| CollectionPoint | `CP#<cpId>` | `METADATA` | `ENTITY#CP` / `<status>#<cpId>` | `MANAGER#<uid>` / `CP#<cpId>` | — |
| Shelter | `SHELTER#<shlId>` | `METADATA` | `ENTITY#SHELTER` / `<status>#<shlId>` | `MANAGER#<uid>` / `SHELTER#<shlId>` | — |
| Donation | `DONATION#<donId>` | `METADATA` | `ENTITY#DONATION` / `<ts>#<donId>` | `CP#<cpId>` / `DONATION#<ts>#<donId>` | — |
| Bundle | `BUNDLE#<bndId>` | `METADATA` | `BUNDLE_STATUS#<status>` / `<cat>#<ts>#<bndId>` | `CP#<cpId>` / `BUNDLE#<status>#<ts>#<bndId>` | `ENTITY#BUNDLE` / `<ts>#<bndId>` |
| Requirement | `REQ#<reqId>` | `METADATA` | `REQ_STATUS#<status>` / `<prioRank>#<due>#<reqId>` | `SHELTER#<shlId>` / `REQ#<ts>#<reqId>` | `ENTITY#REQ` / `<ts>#<reqId>` |
| Claim | `CLAIM#<clmId>` | `METADATA` | `ENTITY#CLAIM` / `<ts>#<clmId>` | `VOLUNTEER#<uid>` / `CLAIM#<ts>#<clmId>` | `REQ#<reqId>` / `CLAIM#<clmId>` |
| Delivery | `DELIVERY#<delId>` | `METADATA` | `ENTITY#DELIVERY` / `<ts>#<delId>` | `SHELTER#<shlId>` / `DELIVERY#<ts>#<delId>` | `VOLUNTEER#<uid>` / `DELIVERY#<ts>#<delId>` |
| InventoryMovement | `MOVEMENT#<cpId>` | `<ts>#<movId>` | `ENTITY#MOVEMENT` / `<ts>#<movId>` | — | — |
| Notification | `NOTIF#<userId>` | `NOTIF#<ntfId>` | `NOTIF_USER#<userId>` / `<ts>#<ntfId>` | — | — |
| AuditLog | `AUDIT#<yyyy-mm>` | `<ts>#<audId>` | `ENTITY#AUDIT` / `<ts>#<audId>` | `ACTOR#<uid>` / `<ts>#<audId>` | — |
| Idempotency | `IDEMP#<uid>#<key>` | `CLAIM` | — | — | — |

## Conditional Write & Transaction Boundaries
1. **User Registration**: `TransactWriteItems` puts `EMAIL#<email>` with `attribute_not_exists(PK)` alongside `USER#<userId>`.
2. **Bundle Creation**: `TransactWriteItems` deducts `availableQuantity` from source donations (`ConditionExpression: availableQuantity >= :take`), creates the `Bundle` (`attribute_not_exists(PK)`), and writes `InventoryMovement` + `AuditLog`.
3. **Volunteer Claim**: `TransactWriteItems` atomically validates `Bundle.status = 'Available' AND quantity = :qty AND attribute_not_exists(activeClaimId)` and `Requirement.quantityRemaining >= :qty`, creates `Claim` + `Delivery`, updates `Bundle` & `Requirement`, writes `InventoryMovement` + `AuditLog` + `Notifications`, and saves the `IDEMP#` record (`ttl` = 24h).
4. **Requirement Cancellation**: `TransactWriteItems` marks `Requirement` `Cancelled`, cancels unpicked `Claim`/`Delivery` items (`ConditionExpression: #status = :claimed`), and releases reserved bundles back to `Available`.

## Exact DynamoDB Table & GSI Requirements
- **Table Name**: `BlanketRunTable` (configured via `DYNAMODB_TABLE`, default `BlanketRunTable`)
- **Region**: `ap-south-1` (Mumbai) for production deployment; Lambda uses its execution region automatically
- **Billing Mode**: `PROVISIONED` (`5 RCU / 5 WCU` on base table + `5 RCU / 5 WCU` on each of `GSI1`, `GSI2`, `GSI3` = `20 RCU / 20 WCU` total)
- **Primary Key**: `PK` (`S`, HASH) + `SK` (`S`, RANGE)
- **Attribute Definitions** (`8` string attributes): `PK`, `SK`, `GSI1PK`, `GSI1SK`, `GSI2PK`, `GSI2SK`, `GSI3PK`, `GSI3SK`
- **Global Secondary Indexes** (`ProjectionType: ALL`):
  - `GSI1`: `GSI1PK` (HASH) + `GSI1SK` (RANGE)
  - `GSI2`: `GSI2PK` (HASH) + `GSI2SK` (RANGE)
  - `GSI3`: `GSI3PK` (HASH) + `GSI3SK` (RANGE)
- **Time To Live (TTL)**: Enabled on `ttl` attribute (auto-expires `IDEMP#` idempotency keys after 24 hours).
- **Point-in-Time Recovery (PITR)**: Disabled (`PointInTimeRecoveryEnabled: false`).
- **Transaction Throughput Note**: Each `claimBundle` `TransactWriteItems` call writes up to 9–10 items (`~18–20` WCUs at 2x transactional cost, plus asynchronous GSI writes). At `5 WCU` provisioned capacity, occasional claims succeed using DynamoDB's burst bucket, **but burst capacity must not be relied upon as guaranteed sustained throughput**; if sustained claim concurrency exceeds ~1 claim every 4 seconds, scale provisioned WCU accordingly.
- **Schema Definition**: See [infrastructure/dynamodb/table-schema.json](../infrastructure/dynamodb/table-schema.json) and [infrastructure/template.yaml](../infrastructure/template.yaml).
