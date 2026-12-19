# Blanket Run

**Every Blanket Counts. Every Delivery Matters.**

[![Event](https://img.shields.io/badge/AWS%20Winter%20Hacks-2026-FF9900?style=flat-square&logo=amazonaws&logoColor=white)](#)
[![Live App](https://img.shields.io/badge/Live%20App-AWS%20Amplify-16A34A?style=flat-square&logo=awsamplify&logoColor=white)](https://blanket-run-imoj3q.amplify.app/)
[![Frontend](https://img.shields.io/badge/Frontend-React%2018%20%7C%20Vite%20%7C%20Tailwind%20CSS-38BDF8?style=flat-square&logo=react&logoColor=white)](#e-technology-stack)
[![Backend](https://img.shields.io/badge/Backend-Node.js%20%7C%20AWS%20Lambda%20%7C%20API%20Gateway-3C873A?style=flat-square&logo=nodedotjs&logoColor=white)](#e-technology-stack)
[![Database](https://img.shields.io/badge/Database-Amazon%20DynamoDB%20(Single--Table)-4053D6?style=flat-square&logo=amazondynamodb&logoColor=white)](#i-database-and-data-safety)

A full-stack winter-relief coordination platform developed for **AWS Winter Hacks 2026** as a solo project, connecting donors, collection points, shelters, volunteers, and administrators with **atomic inventory updates and concurrent claim protection**.

- **Live Web Application**: https://blanket-run-imoj3q.amplify.app/ *(runs in Production Mode backed by AWS Lambda, API Gateway, and DynamoDB in `ap-south-1`)*
- **GitHub Repository**: https://github.com/Nandini51203/Blanket-Run

---

## Table of Contents

- [A. Project Introduction](#a-project-introduction)
- [B. Key Features](#b-key-features)
- [C. What Makes Blanket Run Different?](#c-what-makes-blanket-run-different)
- [D. Application Screenshots](#d-application-screenshots)
- [E. Technology Stack](#e-technology-stack)
- [F. AWS Architecture](#f-aws-architecture)
- [G. Getting Started](#g-getting-started)
- [H. Environment Configuration](#h-environment-configuration)
- [I. Database and Data Safety](#i-database-and-data-safety)
- [J. Security](#j-security)
- [K. Testing](#k-testing)
- [L. Deployment](#l-deployment)
- [M. Project Status and Future Improvements](#m-project-status-and-future-improvements)
- [N. Credits and Acknowledgements](#n-credits-and-acknowledgements)

---

## A. Project Introduction

During winter-relief drives, volunteer groups and community hubs receive essential donations—blankets, jackets, sweaters, socks, and winter clothing—while shelters experience rapidly changing demand. Without centralized coordination, relief operations face three recurring failures:

1. **Inaccurate inventory**: Collection hubs track stock informally, making it hard to separate unbundled donations, packed bundles, damaged items, and reserved stock.
2. **Duplicate volunteer claims**: When two volunteers attempt to claim the same donation bundle concurrently, both requests can receive an apparent success unless conflicting claims are prevented atomically—causing wasted trips and delays for shelters in urgent need.
3. **Broken handovers and requirement drift**: If a shelter updates or cancels a requirement mid-drive, or if a volunteer marks an item picked up before hub handover occurs, stock counts and delivery records quickly go out of sync.

**Blanket Run** solves this by coordinating all participants in a centralized workflow backed by shared inventory and delivery records:

- **Donors** contribute winter essentials recorded at collection points (including donor/group attribution and item condition).
- **Collection Point Managers** log incoming donations, pack ready-to-deliver bundles, track stock and damage, and confirm physical handovers to volunteers.
- **Shelters** submit prioritized winter requirements with deadlines and verify delivery receipts.
- **Volunteers** register their availability and transport capacity, discover matched delivery opportunities, claim bundles without race-condition duplicates, confirm pickups after hub handover, and complete deliveries.
- **Administrators** govern approvals, manage organizations and users, monitor claims/deliveries, resolve inventory discrepancies, review detail-change requests, and audit platform activity.

---

## B. Key Features

> *Note: Donors do not have a separate authenticated platform account. Collection Point Managers or Administrators record incoming donations with donor/group attribution.*

### Administrator
- **Platform Overview & Health**: View organization, user, inventory, claim, delivery, and discrepancy metrics alongside live database health (`GET /api/v1/health/db` checking table and `GSI1`/`GSI2`/`GSI3` status) and platform maintenance toggles (`PATCH /api/v1/admin/platform-status`).
- **Collection Point & Shelter Management**: Create, edit, activate, or deactivate collection points and shelters; assign existing managers or create a new manager account atomically alongside the organization.
- **User & Volunteer Governance**: Approve, reject, suspend, or reactivate self-registered volunteers, collection point managers, and shelter managers (`GET /api/v1/users`, `PATCH /api/v1/users/{id}`).
- **Organization Detail-Change Review**: Approve or reject manager-submitted requests to change an organization's name, street address, or city (`GET /api/v1/organization-change-requests`, `POST /api/v1/organization-change-requests/{id}/review`).
- **Donations, Inventory & Bundles**: Full oversight across all hubs for recording donations, inspecting stock movements, creating/cancelling bundles, and resolving inventory discrepancies (`POST /api/v1/admin/discrepancies/resolve`).
- **Requirements, Claims & Delivery Monitoring**: Monitor shelter requirements, cancelled claims, and in-transit exceptions when a requirement is cancelled after pickup.
- **Reports, Audit Logs & Notifications**: Generate date-filtered operational reports (`GET /api/v1/admin/reports`) with CSV export, browse filterable audit logs (`GET /api/v1/activity`), and view notifications.

### Collection Point Manager
- **Donation Intake & Damage Tracking**: Record incoming donations by category, quantity, unit, condition, and donor/group name; mark damaged quantities cleanly without corrupting totals.
- **Inventory & Movement Tracking**: Monitor unbundled stock, bundled stock, reserved quantities, damaged stock, and inventory movement history scoped strictly to assigned collection points.
- **Bundle Preparation & Unpacking**: Pack available donation items into delivery bundles (`POST /api/v1/bundles`) or unpack/cancel unclaimed bundles back to available stock.
- **Handover Confirmation**: Explicitly confirm physical handover (`POST /api/v1/pickups/{id}/confirm`) before a volunteer can confirm pickup.
- **Schedule & Profile Management**: Update personal details, rotate password, configure operating days (Monday–Sunday, including closed days and per-day schedules) and hours, update hub contact phone, and submit organization detail-change requests.

### Shelter Manager
- **Requirement Creation & Lifecycle**: Post prioritized requirements (`Critical`, `High`, `Medium`, `Low`) with category, unit, requested quantity, and deadline (`POST /api/v1/requirements`); adjust unfulfilled quantities safely or cancel requirements with a reason.
- **Incoming Delivery Visibility**: Track pending handovers, picked-up bundles, and incoming deliveries bound for their shelter.
- **Receipt Verification**: Verify physical receipt of an already-delivered bundle (`POST /api/v1/deliveries/{id}/confirm` with `action: 'verify_receipt'`) to record shelter verification (`shelterVerified: true`) and verification metadata.
- **Schedule, Capacity & Profile Management**: Configure operating days and hours, update shelter contact phone, capacity, and current occupancy, rotate password, and submit organization detail-change requests.

### Volunteer
- **Self-Registration & Approval Status**: Register with contact details, availability schedule, and transport details; newly registered volunteers start in `Pending` status and see a clear approval status banner while operational claim actions remain locked until admin approval.
- **Availability & Transport Profile**: Configure available days (Monday–Sunday, weekdays/weekends/custom, uniform or per-day start/end times), vehicle/transport type, availability notes, and personal details.
- **Opportunity Discovery**: Browse matched bundles (`GET /api/v1/opportunities`) filtered by category, priority, collection point, or shelter, showing only active/approved hubs and shelters with compatible units.
- **Handover-Gated Pickup & Delivery Flow**:
  1. Claim a bundle (Bundle status becomes `Reserved`; Claim and Delivery statuses become `Claimed`).
  2. Wait for the collection-point manager to confirm physical handover (cannot bypass via UI or API).
  3. Confirm pickup (`Picked up`).
  4. Confirm drop-off (`Delivered`, which updates the requirement's fulfilled quantity).
  5. Await shelter receipt verification, which records `shelterVerified: true` (shown in the UI as *"Delivered — Awaiting Shelter Receipt"* / *"Awaiting Shelter Receipt"* until verified).
- **Delivery History & Notifications**: Track active claims, completed runs, contribution logs, and notifications.

---

## C. What Makes Blanket Run Different?

### 1. Zero Duplicate Claims Under Concurrency
When two volunteers try to claim the same bundle at the exact same millisecond, Blanket Run executes an atomic Amazon DynamoDB `TransactWriteItems` transaction (`backend/src/services/claimService.js`) across every affected record:
- **Bundle (`Update`)**: Requires `attribute_exists(PK) AND #status = 'Available' AND quantity = :qty AND attribute_not_exists(activeClaimId)`, reserving it atomically.
- **Requirement (`Update`)**: Requires `attribute_exists(PK) AND (#status = 'Open' OR #status = 'Partially fulfilled') AND quantityRemaining >= :qty AND #unit = :expectedReqUnit`.
- **Claim & Delivery (`Put`)**: Requires `attribute_not_exists(PK)` for both the `CLAIM#` and `DELIVERY#` records.
- **Volunteer User (`ConditionCheck`)**: Verifies at commit time that the volunteer remains in role `volunteer` and `Active` status.
- **Collection Point & Shelter (`ConditionCheck`)**: Verifies at commit time that both the source Collection Point and target Shelter remain in `Approved` status.
- **Movement, Audit & Notifications (`Put`)**: Records the `InventoryMovement`, `AuditLog` (`CLAIM_CREATED`), and claim notifications (volunteer, plus assigned hub/shelter managers).
- **Optional `Idempotency-Key` (`Put`)**: Inserts `IDEMP#<userId>#<key>` (`attribute_not_exists(PK)`, 24h `ttl`) so safe network retries return the existing claim (`200 OK` with `idempotentReplay: true`).

DynamoDB executes `TransactWriteItems` as an atomic, all-or-nothing transaction with conditional checks across every involved item: the winning claim commits all updates atomically (`201 Created`), while a competing claim fails its condition check and receives `409 Conflict` without corrupting inventory or requirement totals.

### 2. Full End-to-End Inventory & Delivery State Machine
Items are tracked across every handoff rather than relying on manual spreadsheets:
- **Donations**: `Available` -> `Bundled` / `Depleted` / `Damaged` (source donation quantities are deducted atomically on bundle creation and restored if an unclaimed bundle is unpacked).
- **Deliveries & Claims**: `Claimed` -> Handover Confirmed (`handoverConfirmed: true`) -> `Picked up` -> `Delivered` -> shelter receipt verification (`shelterVerified: true`).
- **Flag & Metadata Transitions**: Handover confirmation (`handoverConfirmed`) and shelter receipt verification (`shelterVerified`) are recorded as boolean flags with timestamps and actor metadata on the Delivery record rather than separate `Delivery.status` enum states. Both service validation and the DynamoDB `ConditionExpression` reject volunteer pickup confirmation unless `handoverConfirmed === true`, and reject retroactive hub handovers after pickup.

### 3. Compatible Requirement Matching & Unit Safety
- Marketplace matching pairs available bundles from **approved** collection points with open/partially fulfilled requirements from **approved** shelters by **category**, **compatible unit**, and **remaining capacity**.
- Units are strictly validated per category (for example, `Blankets` accepts `pieces` for new records while safely preserving legacy items without silent conversion or ambiguous cross-unit matching).
- Matching sorts opportunities deterministically by **priority rank** (`Critical` -> `High` -> `Medium` -> `Low`), then **due date** (`requiredBy`), so urgent shelter requests surface first.

### 4. Strict Role, Approval & Deactivation Enforcement
- Self-registered **Volunteers**, **Collection Point Managers**, and **Shelter Managers** all start as `Pending` until explicitly approved by an Administrator.
- **Collection Point & Shelter Managers**: Protected by `assertOperationalManagerAccess()`, requiring both an `Active` user account and an `Approved` organization for operational reads and writes; pending, rejected, or deactivated managers are blocked from operational workflows while keeping profile, password, and notification access.
- **Volunteers**: Pending or rejected volunteers can access permitted read-only endpoints (such as viewing their dashboard status and browsing opportunities), while restricted volunteer mutations—claiming bundles (`claimBundle`), confirming pickups (`confirmPickup`), and confirming deliveries (`confirmDelivery`)—require `Active` account status on the backend.
- **Session Revalidation & Reassignment**: Authenticated routes re-fetch the caller's user record to enforce `tokenVersion` and block `Suspended` accounts, and reassigning a collection point or shelter immediately revokes the prior manager's access.

### 5. Auditable Activity and Inventory Movement Trail
Core operational workflows—donations, bundle creation/unpacking, claims, cancellations, handovers, pickups, deliveries, requirement edits/cancellations, organization/user governance, profile/password updates, and discrepancy resolutions—record `AuditLog` entries (and `InventoryMovement` items for stock transitions) alongside the corresponding database updates.

---

## D. Application Screenshots

> **Note**: No screenshot assets are currently stored in this repository (`docs/` contains technical markdown documentation only). Screenshots of the live deployed workspace will be added before final submission.

---

## E. Technology Stack

| Layer | Technologies Verified in Codebase |
|---|---|
| **Frontend** | React 18 (`^18.3.1`), Vite, Tailwind CSS (`^3.4.16`), PostCSS, Autoprefixer, React Router (`^6.28.0`), Axios (`^1.7.9`), Lucide React (`^0.468.0`) |
| **Backend Runtime & API** | Node.js (20.11+ local / `nodejs24.x` `arm64` in Lambda), API Gateway HTTP API v2 event adapter (`backend/src/handlers/apiHandler.js`), Zod (`^3.23.8`) |
| **AWS Services (Deployed)** | AWS Amplify Hosting (`amplify.yml`), Amazon API Gateway HTTP API, AWS Lambda (`nodejs24.x`, ARM64), Amazon DynamoDB (Single-Table + `GSI1`–`GSI3`), AWS Systems Manager Parameter Store (`SecureString`), AWS IAM, Amazon CloudWatch Logs, AWS SAM & CloudFormation (`blanket-run-prod`) |
| **Database Adapters** | Amazon DynamoDB (`DB_ADAPTER=aws` in production) + local DynamoDB-compatible adapter (`LocalDynamoDocumentClient`) for isolated `APP_MODE=demo` |
| **Security & Auth** | Application-managed authentication: Node `crypto.scryptSync` password hashing, `crypto` HS256 JWT, AWS SSM Parameter Store (`SecureString`) secret resolution |

---

## F. AWS Architecture

Blanket Run is deployed on AWS in **`ap-south-1` (Mumbai)** using serverless compute, managed static hosting, and single-table DynamoDB persistence:

```mermaid
flowchart LR
    Browser["Browser (React + Vite SPA)"] -->|"HTTPS"| Amplify["AWS Amplify Hosting\n(blanket-run-imoj3q.amplify.app)"]
    Browser -->|"HTTPS /api/v1/* (CORS)"| APIGW["Amazon API Gateway HTTP API\n(8l2fxjbgdl.execute-api.ap-south-1.amazonaws.com)"]
    APIGW -->|"Lambda Proxy Integration"| Lambda["AWS Lambda\n(blanket-run-api-prod | nodejs24.x arm64)"]
    Lambda -->|"ssm:GetParameter (Cold Start)"| SSM["AWS Systems Manager Parameter Store\n(/blanket-run/prod/jwt-secret SecureString)"]
    Lambda -->|"GetItem / PutItem / UpdateItem / Query / TransactWriteItems"| DDB["Amazon DynamoDB\n(BlanketRunTable + GSI1-3)"]
```

### Component Responsibilities
- **Public Frontend Hosting (`AWS Amplify Hosting`)**: Builds (`amplify.yml`) and serves the React + Vite SPA over HTTPS at https://blanket-run-imoj3q.amplify.app/. Amplify hosts the static frontend only; authentication, password hashing, and JWT verification are implemented directly by the application backend.
- **Serverless Backend Execution (`API Gateway HTTP API` + `AWS Lambda`)**: API Gateway routes `/api/v1/*` requests with strict CORS (`https://blanket-run-imoj3q.amplify.app`) and rate throttling to `blanket-run-api-prod` (`nodejs24.x`, ARM64), with logs retained for 7 days in Amazon CloudWatch Logs.
- **Persistent DynamoDB Storage (`Amazon DynamoDB`)**: Reuses the existing `BlanketRunTable` single-table design with `GSI1`, `GSI2`, and `GSI3` in `ap-south-1` for all production data and conditional transactions.
- **Secure JWT Secret Retrieval (`AWS SSM Parameter Store` + `AWS IAM`)**: The Lambda execution role has scoped `ssm:GetParameter` access to `/blanket-run/prod/jwt-secret` (`SecureString`), loading and caching the JWT signing key in memory on cold start without storing or logging the secret value.

### Live Deployment & Health Verification
- **Public Frontend**: https://blanket-run-imoj3q.amplify.app/
- **API Gateway Base URL**: `https://8l2fxjbgdl.execute-api.ap-south-1.amazonaws.com/prod/api/v1`
- **CloudFormation Stack**: `blanket-run-prod` (`ap-south-1`)
- **Live Health Check Verified (`GET /api/v1/health`)**: Confirmed `success: true`, `status: healthy`, `appMode: production`, `isDemoMode: false`, `database.healthy: true`, and `database.adapter: aws`.
- **Verification Scope**: Local Production Mode workflows have been comprehensively tested, and public login checks have been completed for the account roles against the live deployment.

See [docs/architecture.md](docs/architecture.md) for sequence diagrams and request lifecycle details.

---

## G. Getting Started

### Project Structure
```text
├── frontend/         # React + Vite + Tailwind CSS client SPA (Amplify app root)
├── backend/          # Node.js API handler, services, DynamoDB/local adapters, scripts & tests
├── infrastructure/   # AWS SAM template (template.yaml), table schema & reference IAM policy
├── scripts/          # Cross-service local development runner (dev.mjs)
└── docs/             # Architecture, database design, API, testing & deployment guides
```

### Prerequisites
- **Node.js 20.11+** (developed/tested on Node.js 24; Lambda targets `nodejs24.x`) and **npm**
- **AWS CLI / valid local AWS session** *(only required for Production Mode against `BlanketRunTable`)*
- **AWS SAM CLI** *(only required for validating and building `infrastructure/template.yaml`)*

### 1. Clone the Repository
```bash
git clone https://github.com/Nandini51203/Blanket-Run.git
cd Blanket-Run
```

### 2. Install Dependencies
```bash
npm run install:all
```

### 3. Run in Demo Mode (Local Evaluation — No AWS Required)
Seed or reset the local demonstration dataset (`backend/data/local-db.json`):
```bash
npm run seed
```

Start both the backend (`http://localhost:4000`) and frontend (`http://localhost:5173`) in **Demo Mode**:
```bash
npm run dev:demo
```

Or run each service individually:
```bash
npm run dev:backend:demo
npm run dev:frontend:demo
```

> **Demo Mode Accounts** (**Isolated Demo Mode only** — `APP_MODE=demo`, `DB_ADAPTER=local`; password `DemoPass123!`):
> - **Administrator**: `admin@blanketrun.demo`
> - **Collection Point Managers**: `hub@blanketrun.demo`, `westsidehub@blanketrun.demo`
> - **Shelter Managers**: `shelter@blanketrun.demo`, `lakeview@blanketrun.demo`
> - **Volunteers**: `volunteer1@blanketrun.demo`, `volunteer2@blanketrun.demo`
>
> These sample accounts work **only** in isolated Demo Mode (`POST /api/v1/auth/demo-login` and `seed.js` are blocked in Production Mode) and **must never** be created or used in Production Mode.

### 4. Run Locally in Production Mode (Connects to Existing AWS DynamoDB)
The live public site at https://blanket-run-imoj3q.amplify.app/ already runs against the deployed production AWS backend. If you want to run the backend and frontend locally against the existing `BlanketRunTable` in `ap-south-1`, authenticate your local AWS CLI/SSO session first (never store AWS access keys in env files) and create untracked local override files using the existing supported variables:

**`backend/.env.local`**:
```dotenv
APP_MODE=production
NODE_ENV=production
DB_ADAPTER=aws
AWS_REGION=ap-south-1
DYNAMODB_TABLE=BlanketRunTable
JWT_SECRET_SSM_PARAM=/blanket-run/prod/jwt-secret
CORS_ORIGIN=http://localhost:5173
PORT=4000
```

**`frontend/.env.local`**:
```dotenv
VITE_APP_MODE=production
VITE_API_BASE_URL=http://localhost:4000/api/v1
```

Then start both services:
```bash
npm run dev:production
```

Or run each service separately using their default `package.json` dev commands:
```bash
npm run dev:backend
npm run dev:frontend
```

### 5. Run Backend Tests
```bash
npm test
```

### 6. Build the Frontend for Production
```bash
npm run build
```

### 7. Validate and Build the AWS SAM Template
```bash
sam validate --template-file infrastructure/template.yaml --lint
sam build --template-file infrastructure/template.yaml
```

---

## H. Environment Configuration

Blanket Run strictly separates **Demo Mode** and **Production Mode** in `backend/src/config/env.js`:

| Feature | Demo Mode (`APP_MODE=demo`) | Production Mode (`APP_MODE=production`) |
|---|---|---|
| **Database Adapter** | `DB_ADAPTER=local` (`backend/data/local-db.json`) | `DB_ADAPTER=aws` (Amazon DynamoDB only; startup fails if `local`) |
| **Sample Data & Shortcuts** | Seeded demo data & one-click demo login enabled | Empty database, no seeding, no demo shortcuts or credentials |
| **Self-Registration** | `volunteer`, `collection_point`, `shelter` (`admin` blocked) | Same, and new managers/volunteers stay `Pending` until approved |
| **CORS Policy** | `CORS_ORIGIN=*` allowed locally | Wildcard `*` rejected; explicit origin required |
| **JWT Secret Source** | Local `JWT_SECRET` (with local dev fallback when `NODE_ENV!=production`) | `JWT_SECRET_SSM_PARAM` (`SecureString`) or strong `>= 32`-char `JWT_SECRET` |

### Reference Files
- Backend template: [`backend/.env.example`](backend/.env.example)
- Frontend template: [`frontend/.env.example`](frontend/.env.example)

### Backend Environment Variables
| Variable | Purpose | Production Value / Pattern |
|---|---|---|
| `APP_MODE` | Switches between evaluation and live enforcement | `production` (or `demo`) |
| `NODE_ENV` | Node environment | `production` (or `development`) |
| `DB_ADAPTER` | Selects database backend (`aws` or `local`) | `aws` |
| `AWS_REGION` | AWS region for DynamoDB and SSM clients (auto-set in Lambda) | `ap-south-1` |
| `DYNAMODB_TABLE` | Target DynamoDB single-table name | `BlanketRunTable` |
| `JWT_SECRET_SSM_PARAM` | SSM `SecureString` parameter name for JWT signing key | `/blanket-run/prod/jwt-secret` |
| `CORS_ORIGIN` | Allowed frontend origin for API responses | `https://blanket-run-imoj3q.amplify.app` in prod / `http://localhost:5173` locally |
| `PORT` | Local Express-free HTTP server port (`src/localServer.js`) | `4000` |
| `RATE_LIMIT_MAX` | Per-IP, per-process sliding-window limit per minute (warm Lambda container / local server) | Defaults to `180` if unset; `120` in `.env.example` & `template.yaml` |

### Frontend Environment Variables
| Variable | Purpose | Value |
|---|---|---|
| `VITE_APP_MODE` | Frontend mode hint (also enforced from `/api/v1/platform/status`) | `production` (or `demo`) |
| `VITE_API_BASE_URL` | Base URL for REST API v1 requests | `https://8l2fxjbgdl.execute-api.ap-south-1.amazonaws.com/prod/api/v1` in prod / `http://localhost:4000/api/v1` locally |

### Local Env Loading & Security Notes
- `backend/src/config/env.js` automatically loads `backend/.env.local` then `backend/.env` without overwriting existing shell variables, skips local overrides when `APP_MODE=demo`, and is disabled inside AWS Lambda and `node --test` runs.
- `.gitignore` excludes environment files and overrides (`.env`, `.env.local`, `.env.*`, `frontend/.env`, `frontend/.env.local`, `backend/.env`, `backend/.env.local` while preserving `!.env.example`), key/certificate files (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.crt`), `node_modules/` (including `frontend/node_modules/` and `backend/node_modules/`), build outputs (`frontend/dist/`, `backend/dist/`), local data/logs (`backend/data/`, `*.log`, `npm-debug.log*`), and `.aws-sam/`.
- **Never** store AWS access keys, secret access keys, session tokens, or real JWT secret values in `.env*` files or Git. Authenticate locally via standard AWS CLI / SSO sessions, and use Lambda's IAM execution role in AWS.

---

## I. Database and Data Safety

Blanket Run uses a **Single-Table Amazon DynamoDB design** (`BlanketRunTable` in `ap-south-1`). Normal reads use bounded `Query` or `GetItem` lookups via the primary key and three Global Secondary Indexes—**never full-table `Scan` operations**.

| Key / Index | Key Schema | Access Patterns |
|---|---|---|
| **Base Table** | `PK` (S), `SK` (S) | Point lookups and atomic conditional `TransactWriteItems` operations across `USER#`, `EMAIL#`, `CP#`, `SHELTER#`, `DONATION#`, `BUNDLE#`, `REQ#`, `CLAIM#`, `DELIVERY#`, `MOVEMENT#`, `NOTIF#`, `AUDIT#`, `IDEMP#`, `ORG_CHANGE#`, `CONFIG#`, `SYSTEM#` |
| **GSI1** | `GSI1PK` (S), `GSI1SK` (S) | Entity listings (`ENTITY#*`), bundle status/category (`BUNDLE_STATUS#*`), requirement status/priority/due (`REQ_STATUS#*`), user notifications (`NOTIF_USER#*`) |
| **GSI2** | `GSI2PK` (S), `GSI2SK` (S) | Scoped lookups by manager (`MANAGER#*`), collection point (`CP#*`), shelter (`SHELTER#*`), organization (`ORG#*` for `ORG_CHANGE` requests), volunteer (`VOLUNTEER#*`), and audit actor (`ACTOR#*`) |
| **GSI3** | `GSI3PK` (S), `GSI3SK` (S) | All bundles/requirements listings, claims by requirement (`REQ#*`), and deliveries by volunteer (`VOLUNTEER#*`) |

### Production Data Preservation Rules
- **Reuse the existing `BlanketRunTable`**: `infrastructure/template.yaml` intentionally does **not** declare an `AWS::DynamoDB::Table` resource; it references the existing table via the `DynamoTableName` parameter (`BlanketRunTable`) so stack deployments cannot recreate or overwrite existing production data.
- **Demo seeding is blocked in production**: `npm run seed` (`backend/src/scripts/seed.js`) aborts immediately if `APP_MODE=production` or `DB_ADAPTER=aws`.
- **One-time admin bootstrap**: On a brand-new empty production table only, an administrator can be created once via `npm --prefix backend run bootstrap-admin`, protected by a singleton lock (`PK=SYSTEM#BOOTSTRAP`, `SK=ADMIN`).

See [docs/database-design.md](docs/database-design.md) for the complete schema reference.

---

## J. Security

Verified security controls implemented across backend and infrastructure:
- **Password Hashing**: `crypto.scryptSync` with a 16-byte random salt per password and `crypto.timingSafeEqual` verification (`backend/src/utils/crypto.js`), enforcing length, character variety, and whitespace checks (`backend/src/schemas/validators.js`).
- **JWT & Secret Management**: HS256 JWTs signed via Node `crypto`; production fetches the signing secret at runtime from AWS SSM Parameter Store (`SecureString`) via scoped `ssm:GetParameter` (`JWT_SECRET_SSM_PARAM`) and caches it in memory without logging.
- **IAM Least Privilege**: The Lambda execution policy in `infrastructure/template.yaml` scopes DynamoDB actions strictly to `BlanketRunTable` and `/index/*` and scopes SSM reads strictly to `JWT_SECRET_SSM_PARAM`.
- **Authentication, RBAC & Status Enforcement**:
  - Protected routes re-fetch user records to verify `tokenVersion` (invalidating older tokens after password rotation) and reject `Suspended` accounts.
  - `requireRole()` enforces endpoint roles, and admins cannot overwrite other users' passwords via user management.
  - `Pending`/`Rejected` volunteers retain permitted read-only access (such as browsing opportunities and viewing dashboard status) while volunteer claim, pickup, and delivery mutations require `Active` status; Collection Point and Shelter Managers require both an `Active` user account and an `Approved` organization for operational routes.
- **Cross-Organization Ownership Validation**: Collection point and shelter managers cannot spoof `collectionPointId` or `shelterId` query/body parameters to access or modify another organization's records.
- **Atomic Conditional Transactions**: `TransactWriteItems` with `ConditionExpression` prevents concurrent double claims, negative stock, and handover bypasses.
- **Input Validation & Sanitization**: Zod schemas with `sanitizeText` control-character/angle-bracket sanitization and parameterized error responses that withhold stack traces and secrets.
- **Audit Logging & Rate Limiting**: Core operational mutations append `AuditLog` entries, and `apiHandler.js` enforces an in-memory per-IP, per-process sliding-window rate limit (`RATE_LIMIT_MAX`, defaulting to `180` req/min when unset or `120` req/min in `template.yaml` / `.env.example`) alongside API Gateway HTTP API throttling (`25` req/s rate, `50` burst).

---

## K. Testing

Backend automated tests use Node.js's built-in test runner (`node --test tests/*.test.js`) against `LocalDynamoDocumentClient` (isolated local/in-memory DynamoDB simulation enforcing `ConditionExpression`, GSIs, and `TransactWriteItems` with no live AWS mutations).

| Check | Command | What It Verifies |
|---|---|---|
| **Backend Test Suite** | `npm test` | Covers `16` test files in `backend/tests/`: concurrency & idempotency, inventory integrity, handover & pickup security, RBAC, volunteer & manager approvals, organization deactivation, operating days, profile & availability management, password management, admin dashboard/reports, and demo/production isolation |
| **Frontend Production Build** | `npm run build` | Compiles and bundles the React + Vite + Tailwind CSS application into `frontend/dist` |
| **SAM Lint Validation** | `sam validate --template-file infrastructure/template.yaml --lint` | Validates SAM syntax, CloudFormation lint rules, IAM policy references, and parameter usage |
| **SAM Package Build** | `sam build --template-file infrastructure/template.yaml` | Builds the Lambda deployment bundle using `backend/.samignore` exclusions (tests, local DB, scripts, `.env*`) |

See [docs/testing.md](docs/testing.md) for detailed test suite scenarios.

---

## L. Deployment

### Deployed AWS Resources (`ap-south-1`)
- **Live Frontend**: https://blanket-run-imoj3q.amplify.app/ (AWS Amplify Hosting)
- **API Gateway HTTP API**: `https://8l2fxjbgdl.execute-api.ap-south-1.amazonaws.com`
- **API Base URL**: `https://8l2fxjbgdl.execute-api.ap-south-1.amazonaws.com/prod/api/v1`
- **CloudFormation Stack**: `blanket-run-prod`
- **Lambda Function**: `blanket-run-api-prod` (`nodejs24.x`, ARM64)
- **CloudWatch Log Group**: `/aws/lambda/blanket-run-api-prod` (`7`-day retention)
- **DynamoDB Table Reused**: `BlanketRunTable` (`GSI1`, `GSI2`, `GSI3`)
- **SSM Parameter (`SecureString`)**: `/blanket-run/prod/jwt-secret`

### Reproducible Deployment Instructions

1. **Prerequisites (`ap-south-1`)**:
   - Ensure `BlanketRunTable` (`GSI1`, `GSI2`, `GSI3`) and SSM `SecureString` `/blanket-run/prod/jwt-secret` exist in `ap-south-1`. `infrastructure/template.yaml` omits `AWS::DynamoDB::Table` and binds `DynamoTableName=BlanketRunTable` so existing production data is never recreated or overwritten.
   - Never commit or store the SSM secret value in Git, CloudFormation, or `.env*` files.

2. **Validate, Build, and Deploy Backend via AWS SAM**:
   ```bash
   sam validate --template-file infrastructure/template.yaml --lint
   sam build --template-file infrastructure/template.yaml
   sam deploy \
     --stack-name blanket-run-prod \
     --region ap-south-1 \
     --resolve-s3 \
     --capabilities CAPABILITY_IAM \
     --parameter-overrides \
       EnvironmentName=prod \
       DynamoTableName=BlanketRunTable \
       FrontendOrigin=https://blanket-run-imoj3q.amplify.app \
       JwtSecretSsmParam=/blanket-run/prod/jwt-secret
   ```
   > Including `--resolve-s3` ensures deployment succeeds from a fresh clone without relying on a local untracked `samconfig.toml`.

3. **Configure Frontend Hosting (`AWS Amplify Hosting` + [`amplify.yml`](amplify.yml))**:
   - Repository: `Nandini51203/Blanket-Run` (`appRoot: frontend`, artifact directory `dist`).
   - Amplify environment variables:
     - `VITE_APP_MODE=production`
     - `VITE_API_BASE_URL=https://8l2fxjbgdl.execute-api.ap-south-1.amazonaws.com/prod/api/v1`
   - Exact CORS origin (`FrontendOrigin`): `https://blanket-run-imoj3q.amplify.app`.
   - SPA rewrite rule in Amplify Console: `/<*>` -> `/index.html` (`200 (Rewrite)`) so React Router paths resolve cleanly on direct navigation.

4. **New AWS Environment Notes** *(only if provisioning a brand-new environment rather than redeploying the existing one)*:
   - **`FrontendOrigin` ordering**: Set `FrontendOrigin` to the actual Amplify Hosting domain; for a brand-new environment, provision the Amplify app first (or deploy SAM and then update `FrontendOrigin` once Amplify generates its URL).
   - **First-admin bootstrap**: On a brand-new **empty** production DynamoDB table only, create the initial administrator once using `npm --prefix backend run bootstrap-admin` (do not run against an already-populated production table).

See [docs/deployment.md](docs/deployment.md) and [infrastructure/README.md](infrastructure/README.md) for cost-control notes and detailed operational guidance. No secrets or production login credentials are published in this repository.

---

## M. Project Status and Future Improvements

### Completed
- **Public Frontend & Backend Deployed**: React + Vite + Tailwind CSS SPA live on AWS Amplify Hosting (https://blanket-run-imoj3q.amplify.app/), connected to Amazon API Gateway HTTP API and AWS Lambda (`blanket-run-api-prod`, stack `blanket-run-prod`) in `ap-south-1`.
- **Existing DynamoDB & SSM Integration**: Existing single-table `BlanketRunTable` (`GSI1`–`GSI3`) reused safely without recreation, and JWT signing secret loaded from SSM Parameter Store (`SecureString`).
- **Verification Completed**: Live `/api/v1/health` verified (`status: healthy`, `appMode: production`, `isDemoMode: false`, `database.healthy: true`, `database.adapter: aws`), public Admin login and role-based login checks completed, plus comprehensive local Production Mode end-to-end testing and 16 backend test suites (`LocalDynamoDocumentClient`).
- **Core Platform Workflows**: Role workspaces for Administrator, Collection Point Manager, Shelter Manager, and Volunteer; atomic bundle claiming; handover-gated pickups; inventory reconciliation; approval/deactivation enforcement; organization detail-change reviews; operating/availability schedules; and admin reports with CSV export.

### Future Improvements
- **Full Public End-to-End Test Pass**: Run complete multi-role delivery lifecycle walkthroughs against the live Amplify + API Gateway deployment and add application screenshots to `docs/` / `README.md`.
- **Automated Frontend E2E Tests**: Add browser-level Playwright/Vitest UI tests alongside the existing backend test suite.
- **Explicit Unit Conversion Rules**: Controlled conversions between bulk `packs`/`boxes` and individual `pieces` where hubs unpack bulk shipments.
- **In-App Email Verification & Alerts**: Email verification for profile email changes and delivery milestone alerts once an email provider is approved.
- **Optional Geospatial Routing**: Address distance sorting if a low-cost geocoding/routing integration is approved post-hackathon.

---

## N. Credits and Acknowledgements

- **Developed by**: Solo developer for **AWS Winter Hacks 2026**
- **Additional Documentation**: [Architecture](docs/architecture.md) · [Database Design](docs/database-design.md) · [API Reference](docs/api-documentation.md) · [Testing Guide](docs/testing.md) · [Deployment Guide](docs/deployment.md)
- **AI-Assisted Development Disclosure**: Parts of code scaffolding, security/concurrency auditing, debugging, and documentation drafting were assisted using **ChatGPT** and **Google Antigravity**. All application design decisions, code changes, testing, and validation checks were reviewed and verified by the developer.
