# Blanket Run

**Every Blanket Counts. Every Delivery Matters.**

[![Event](https://img.shields.io/badge/AWS%20Winter%20Hacks-2026-FF9900?style=flat-square&logo=amazonaws&logoColor=white)](#)
[![Frontend](https://img.shields.io/badge/Frontend-React%2018%20%7C%20Vite%20%7C%20Tailwind%20CSS-38BDF8?style=flat-square&logo=react&logoColor=white)](#e-technology-stack)
[![Backend](https://img.shields.io/badge/Backend-Node.js%20%7C%20AWS%20Lambda%20%7C%20API%20Gateway-3C873A?style=flat-square&logo=nodedotjs&logoColor=white)](#e-technology-stack)
[![Database](https://img.shields.io/badge/Database-Amazon%20DynamoDB%20(Single--Table)-4053D6?style=flat-square&logo=amazondynamodb&logoColor=white)](#i-database-and-data-safety)
[![Deployment Status](https://img.shields.io/badge/Public%20Deployment-Pending%20(DynamoDB%20Active)-F59E0B?style=flat-square)](#f-aws-architecture)

A full-stack winter-relief coordination platform developed for **AWS Winter Hacks 2026** as a solo project, connecting donors, collection points, shelters, volunteers, and administrators with **atomic inventory locking and concurrent claim protection**.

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
2. **Duplicate volunteer claims**: When two volunteers attempt to claim the same donation bundle at the same time, both think they succeeded—causing wasted trips and delays for shelters in urgent need.
3. **Broken handovers and requirement drift**: If a shelter updates or cancels a requirement mid-drive, or if a volunteer marks an item picked up before hub handover occurs, stock counts and delivery records quickly go out of sync.

**Blanket Run** solves this by coordinating all participants in a single ledger-backed workflow:

- **Donors** contribute winter essentials recorded at collection points (including donor/group attribution and item condition).
- **Collection Point Managers** log incoming donations, pack ready-to-deliver bundles, track stock and damage, and confirm physical handovers to volunteers.
- **Shelters** submit prioritized winter requirements with deadlines and verify delivery receipts.
- **Volunteers** register their availability and transport capacity, discover matched delivery opportunities, claim bundles without race-condition duplicates, confirm pickups after hub handover, and complete deliveries.
- **Administrators** govern approvals, manage organizations and users, monitor claims/deliveries, resolve inventory discrepancies, review detail-change requests, and audit platform activity.

---

## B. Key Features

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
- **Receipt Verification**: Verify physical receipt (`POST /api/v1/deliveries/{id}/confirm`) to close the delivery and increment `quantityFulfilled`.
- **Schedule, Capacity & Profile Management**: Configure operating days and hours, update shelter contact phone, capacity, and current occupancy, rotate password, and submit organization detail-change requests.

### Volunteer
- **Self-Registration & Approval Status**: Register with contact details, availability schedule, and transport details; newly registered volunteers start in `Pending` status and see a clear approval status banner while operational claim actions remain locked until admin approval.
- **Availability & Transport Profile**: Configure available days (Monday–Sunday, weekdays/weekends/custom, uniform or per-day start/end times), vehicle/transport type, availability notes, and personal details.
- **Opportunity Discovery**: Browse matched bundles (`GET /api/v1/opportunities`) filtered by category, priority, collection point, or shelter, showing only active/approved hubs and shelters with compatible units.
- **Handover-Gated Pickup & Delivery Flow**:
  1. Claim a bundle (`Reserved` / `Claimed`).
  2. Wait for collection-point handover confirmation (cannot bypass via UI or API).
  3. Confirm pickup (`Picked up`).
  4. Confirm drop-off (`Pending shelter verification`), after which the shelter confirms receipt (`Delivered`).
- **Delivery History & Notifications**: Track active claims, completed runs, contribution logs, and notifications.

---

## C. What Makes Blanket Run Different?

### 1. Zero Duplicate Claims Under Concurrency
When two volunteers try to claim the same bundle at the exact same millisecond, Blanket Run executes an atomic Amazon DynamoDB `TransactWriteItems` transaction (`backend/src/services/claimService.js`) with conditional checks across every affected record:
- The **bundle** must still be `Available`, match the expected quantity, and have no `activeClaimId`.
- The **shelter requirement** must be `Open` or `Partially fulfilled` with sufficient `quantityRemaining`.
- The **claim** and **delivery** keys must not already exist.
- Optional **`Idempotency-Key`** records (`IDEMP#<userId>#<key>`) ensure safe network retries return the existing claim (`200 OK` with `idempotentReplay: true`) rather than failing or duplicating work.

DynamoDB serializes the transaction: the first volunteer commits all updates atomically (`201 Created`), and the second immediately receives `409 Conflict` without corrupting inventory or requirement totals.

### 2. Full End-to-End Inventory & Delivery State Machine
Items are tracked across every handoff rather than relying on manual spreadsheets:
- **Donations**: `Available` -> `BUNDLED` / `Depleted` / `Damaged` (source donation quantities are deducted atomically on bundle creation and restored if an unclaimed bundle is unpacked).
- **Deliveries & Claims**: `Claimed` (awaiting hub handover) -> Handover Confirmed -> `Picked up` -> Volunteer Delivered -> `Delivered` (shelter-verified).
- **Handover Enforcement**: Both service validation and the DynamoDB `ConditionExpression` reject volunteer pickup confirmation unless `handoverConfirmed === true`, and reject retroactive hub handovers after pickup.

### 3. Compatible Requirement Matching & Unit Safety
- Marketplace matching pairs available bundles from **approved** collection points with open/partially fulfilled requirements from **approved** shelters by **category**, **compatible unit**, and **remaining capacity**.
- Units are strictly validated per category (for example, `Blankets` accepts `pieces` for new records while safely preserving legacy items without silent conversion or ambiguous cross-unit matching).
- Matching sorts opportunities deterministically by **priority rank** (`Critical` -> `High` -> `Medium` -> `Low`), then **due date** (`requiredBy`), so urgent shelter requests surface first.

### 4. Strict Role, Approval & Deactivation Enforcement
- Self-registered **Volunteers**, **Collection Point Managers**, and **Shelter Managers** all start as `Pending` until explicitly approved by an Administrator.
- Authenticated routes re-fetch the caller's user record from the database to enforce `tokenVersion` and block `Suspended` accounts, while operational endpoints (dashboards, donations, inventory, bundles, requirements, claims, pickups, deliveries, and activity logs) additionally enforce `Active` user status and `Approved` organization status—preventing stale JWTs from reading or mutating operational data after suspension or deactivation, while still letting pending/deactivated accounts inspect their status, notifications, and profile.
- Reassigning a collection point or shelter immediately revokes the prior manager's access to that organization.

### 5. Auditable Activity and Inventory Movement Trail
Core operational workflows—donations, bundle creation/unpacking, claims, cancellations, handovers, pickups, deliveries, requirement edits/cancellations, organization/user governance, profile/password updates, and discrepancy resolutions—record `AuditLog` entries (and `InventoryMovement` items for stock transitions) alongside the corresponding database updates.

---

## D. Application Screenshots

> **Note**: No screenshot assets are currently stored in this repository. Before final hackathon submission, add screenshots to a directory such as `docs/screenshots/` and link them here:
>
> - `Landing Page & Public Impact` (Demo vs Production mode indicator and live impact counters)
> - `Volunteer Pickup Marketplace` (Priority-sorted, unit-compatible bundle opportunities)
> - `Collection Point Inventory & Pending Handovers` (Unbundled vs bundled stock and handover action)
> - `Volunteer My Claims` (`Awaiting Collection Point Handover` vs `Confirm Pickup` states)
> - `Shelter Requirements & Receipt Verification` (Requirement progress bars and delivery confirmation)
> - `Admin Overview, Reports & Organization Management` (Metrics, database health, CSV reports, and approvals)

---

## E. Technology Stack

| Layer | Technologies Verified in Codebase |
|---|---|
| **Frontend** | React 18 (`^18.3.1`), Vite, Tailwind CSS (`^3.4.16`), PostCSS, Autoprefixer, React Router (`^6.28.0`), Axios (`^1.7.9`), Lucide React (`^0.468.0`) |
| **Backend Runtime & API** | Node.js (20.11+ local / `nodejs24.x` `arm64` in Lambda), API Gateway HTTP API v2 event adapter (`backend/src/handlers/apiHandler.js`), Zod (`^3.23.8`) |
| **AWS SDK** | AWS SDK for JavaScript v3 (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-ssm`) |
| **Database** | Amazon DynamoDB (Single-Table Design with `GSI1`, `GSI2`, `GSI3`) + local ACID DynamoDB-compatible adapter (`LocalDynamoDocumentClient`) for `APP_MODE=demo` |
| **Security & Auth** | Node `crypto.scryptSync` password hashing, `crypto` HS256 JWT, AWS SSM Parameter Store (`SecureString`) secret resolution |
| **Infrastructure & Hosting** | AWS SAM (`infrastructure/template.yaml`), Amazon CloudWatch Logs, AWS Amplify Hosting (`amplify.yml` — planned public hosting target, not yet deployed) |

---

## F. AWS Architecture

```mermaid
flowchart LR
    Browser["Browser (React + Vite SPA)"] -->|"HTTPS"| Amplify["AWS Amplify Hosting (Planned)"]
    Browser -->|"HTTPS /api/v1/* (CORS)"| APIGW["Amazon API Gateway HTTP API (Planned Deploy)"]
    APIGW -->|"Lambda Proxy Integration"| Lambda["AWS Lambda: blanket-run-api-prod (Planned Deploy)"]
    Lambda -->|"ssm:GetParameter (Cold Start)"| SSM["AWS SSM Parameter Store (/blanket-run/prod/jwt-secret) (Active)"]
    Lambda -->|"GetItem / Query / TransactWriteItems"| DDB["Amazon DynamoDB: BlanketRunTable + GSI1-3 (Active in ap-south-1)"]
```

### Deployed vs Planned State (Honest Status)
- **Active in AWS (`ap-south-1`)**:
  - **Amazon DynamoDB**: Table `BlanketRunTable` with `GSI1`, `GSI2`, and `GSI3` already exists and is actively used when running the backend locally in **Production Mode** (`APP_MODE=production`, `DB_ADAPTER=aws`).
  - **AWS SSM Parameter Store**: `SecureString` parameter `/blanket-run/prod/jwt-secret` exists in `ap-south-1` and is resolved at runtime via `@aws-sdk/client-ssm` without storing or logging the secret value in code or environment files.
- **Not Yet Publicly Deployed**:
  - **AWS Lambda** (`BlanketRunApiFunction`), **Amazon API Gateway HTTP API** (`BlanketRunHttpApi`), **Amazon CloudWatch Logs** (`ApiLogGroup`), and **AWS Amplify Hosting** have **not** yet been deployed to a public URL. Public hosting configuration is defined in [infrastructure/template.yaml](infrastructure/template.yaml) and [amplify.yml](amplify.yml).

See [docs/architecture.md](docs/architecture.md) for sequence diagrams and request lifecycle details.

---

## G. Getting Started

### Prerequisites
- **Node.js 20.11+** (developed/tested on Node.js 24; Lambda targets `nodejs24.x`) and **npm**
- **AWS CLI / valid local AWS session** *(only required for Production Mode against `BlanketRunTable`)*
- **AWS SAM CLI** *(only required for validating and building `infrastructure/template.yaml`)*

### 1. Clone the Repository
```bash
git clone <repository-url>
cd BlanketRun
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
Ensure you have an active AWS session for `ap-south-1` with permissions to access `BlanketRunTable` and `/blanket-run/prod/jwt-secret`, and configure `backend/.env.local` and `frontend/.env.local` (see [H. Environment Configuration](#h-environment-configuration)). Then start both services:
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
| `CORS_ORIGIN` | Allowed frontend origin for API responses | `http://localhost:5173` locally / Amplify URL in prod |
| `PORT` | Local Express-free HTTP server port (`src/localServer.js`) | `4000` |
| `RATE_LIMIT_MAX` | Per-IP, per-process sliding-window limit per minute (warm Lambda container / local server) | Defaults to `180` if unset; `120` in `.env.example` & `template.yaml` |

### Frontend Environment Variables
| Variable | Purpose | Example |
|---|---|---|
| `VITE_APP_MODE` | Frontend mode hint (also enforced from `/api/v1/platform/status`) | `production` (or `demo`) |
| `VITE_API_BASE_URL` | Base URL for REST API v1 requests | `http://localhost:4000/api/v1` locally / API Gateway URL in prod |

### Local Env Loading & Security Notes
- `backend/src/config/env.js` automatically loads `backend/.env.local` then `backend/.env` without overwriting existing shell variables, skips local overrides when `APP_MODE=demo`, and is disabled inside AWS Lambda and `node --test` runs.
- `.gitignore` excludes `.env`, `.env.local`, `backend/.env`, `backend/.env.local`, `frontend/.env`, `frontend/.env.local`, `backend/data/`, and `.aws-sam/`.
- **Never** store AWS access keys, secret access keys, session tokens, or real JWT secret values in `.env*` files or Git. Authenticate locally via standard AWS CLI / SSO sessions, and use Lambda's IAM execution role in AWS.

---

## I. Database and Data Safety

Blanket Run uses a **Single-Table Amazon DynamoDB design** (`BlanketRunTable` in `ap-south-1`). Normal reads use bounded `Query` or `GetItem` lookups via the primary key and three Global Secondary Indexes—**never full-table `Scan` operations**.

| Key / Index | Key Schema | Access Patterns |
|---|---|---|
| **Base Table** | `PK` (S), `SK` (S) | Point lookups and ACID `TransactWriteItems` locks across `USER#`, `EMAIL#`, `CP#`, `SHELTER#`, `DONATION#`, `BUNDLE#`, `REQ#`, `CLAIM#`, `DELIVERY#`, `MOVEMENT#`, `NOTIF#`, `AUDIT#`, `IDEMP#`, `ORG_CHANGE#`, `SYSTEM#` |
| **GSI1** | `GSI1PK` (S), `GSI1SK` (S) | Entity listings (`ENTITY#*`), bundle status/category (`BUNDLE_STATUS#*`), requirement status/priority/due (`REQ_STATUS#*`), user notifications (`NOTIF_USER#*`) |
| **GSI2** | `GSI2PK` (S), `GSI2SK` (S) | Scoped lookups by manager (`MANAGER#*`), collection point (`CP#*`), shelter (`SHELTER#*`), volunteer (`VOLUNTEER#*`), and audit actor (`ACTOR#*`) |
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
- **JWT Authentication & Secret Isolation**: HS256 JWTs signed via Node `crypto`; production retrieves the signing secret at runtime from AWS SSM Parameter Store (`SecureString`) via `ssm:GetParameter` (`JWT_SECRET_SSM_PARAM`) and caches it in memory without logging.
- **Strict Role-Based Access Control (RBAC)**: Protected routes enforce allowed roles via `requireRole()`, and admins cannot arbitrarily overwrite other users' passwords through user management.
- **Approval & Deactivation Guards**: All authenticated endpoints validate session `tokenVersion` and current user existence/status in the database (blocking `Suspended` accounts), while operational endpoints additionally block `Pending` or `Rejected` users and `Pending` or `Deactivated` organizations—leaving only account/profile status, password management, and notifications accessible to restricted users.
- **Cross-Organization Ownership Validation**: Collection point and shelter managers cannot spoof `collectionPointId` or `shelterId` query/body parameters to read or mutate another organization's inventory, donations, requirements, claims, or deliveries.
- **Atomic Conditional Transactions**: `TransactWriteItems` + `ConditionExpression` prevents double claims, negative stock, invalid bundle quantity edits, or handover bypasses.
- **Input Validation & Sanitization**: Zod request schemas combined with control-character/angle-bracket text sanitization (`sanitizeText`) and parameterized error handling that withholds internal stack traces or secrets.
- **Audit Logging & Rate Limiting**: Core operational mutations append `AuditLog` items, and `apiHandler.js` enforces an in-memory per-IP, per-process sliding-window rate limit (`RATE_LIMIT_MAX`, defaulting to `180` req/min when unset or `120` req/min in `template.yaml` / `.env.example`) alongside API Gateway HTTP API route throttling.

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

> **Important**: Public AWS deployment (Lambda, API Gateway HTTP API, and Amplify Hosting) has **not** been executed yet. The existing DynamoDB table `BlanketRunTable` and SSM parameter `/blanket-run/prod/jwt-secret` in `ap-south-1` must be **reused and preserved**, never recreated or seeded.

Intended deployment sequence when ready to publish:

1. **Verify Existing Prerequisites in `ap-south-1`**:
   - Confirm `BlanketRunTable` (with `GSI1`, `GSI2`, `GSI3`) and SSM `SecureString` `/blanket-run/prod/jwt-secret` exist in `ap-south-1`.
2. **Build and Deploy Serverless Backend (AWS SAM)**:
   ```bash
   sam build --template-file infrastructure/template.yaml
   sam deploy --guided --region ap-south-1 --parameter-overrides EnvironmentName=prod DynamoTableName=BlanketRunTable FrontendOrigin=https://<your-amplify-domain> JwtSecretSsmParam=/blanket-run/prod/jwt-secret
   ```
   - `infrastructure/template.yaml` creates `BlanketRunHttpApi` (with `ThrottlingRateLimit: 25`, `ThrottlingBurstLimit: 50`), `ApiLogGroup` (`RetentionInDays: 7`), and `BlanketRunApiFunction` (`nodejs24.x`, `arm64`, least-privilege DynamoDB + SSM role), and binds `DYNAMODB_TABLE` to the existing `BlanketRunTable`.
   - Record the stack's `ApiBaseUrl` output (`https://<api-id>.execute-api.ap-south-1.amazonaws.com/prod/api/v1`).
3. **Configure AWS Amplify Hosting (`amplify.yml`)**:
   - Connect the repository's production branch in AWS Amplify Hosting (`appRoot: frontend`).
   - Set Amplify environment variables:
     - `VITE_APP_MODE=production`
     - `VITE_API_BASE_URL=<ApiBaseUrl from SAM output>`
   - Configure an Amplify SPA rewrite rule (`/<*>` -> `/index.html`, `200 (Rewrite)`) so React Router routes such as `/login`, `/explore`, and `/dashboard/admin` resolve cleanly on direct refresh.
   - Update `FrontendOrigin` in the SAM stack to the live `https://...amplifyapp.com` URL so API Gateway and Lambda CORS headers allow requests strictly from the hosted frontend.

See [docs/deployment.md](docs/deployment.md) and [infrastructure/README.md](infrastructure/README.md) for cost-control notes and detailed operational guidance.

---

## M. Project Status and Future Improvements

### Completed
- End-to-end React + Vite + Tailwind CSS role workspaces for Administrator, Collection Point Manager, Shelter Manager, and Volunteer.
- Serverless-ready Node.js REST API (`backend/src/handlers/apiHandler.js`) with local HTTP server wrapper (`backend/src/localServer.js`).
- Single-table Amazon DynamoDB integration (`BlanketRunTable` in `ap-south-1`) and local ACID fallback (`APP_MODE=demo`).
- SSM Parameter Store JWT secret loading (`JWT_SECRET_SSM_PARAM`).
- Atomic bundle claiming, handover-gated pickups, inventory reconciliation, role/approval/deactivation enforcement, organization detail-change reviews, operating/availability schedules, admin reports with CSV export, and 16 backend test suites.
- SAM template (`infrastructure/template.yaml`) updated to reuse the existing `BlanketRunTable` without attempting table creation.

### Pending Public Deployment
- Deploying the SAM stack (API Gateway HTTP API + Lambda + CloudWatch Logs) to AWS.
- Hosting the frontend on AWS Amplify Hosting with live `VITE_API_BASE_URL` and CORS `FrontendOrigin`.
- Adding live application screenshots to `README.md` / `docs/`.

### Future Improvements
- **Automated Frontend E2E Tests**: Add browser-level Playwright/Vitest UI tests alongside the existing backend test suite.
- **Explicit Unit Conversion Rules**: Controlled conversions between bulk `packs`/`boxes` and individual `pieces` where hubs unpack bulk shipments.
- **In-App Email Verification & Alerts**: Email verification for profile email changes and delivery milestone alerts once an email provider is approved.
- **Optional Geospatial Routing**: Address distance sorting if a low-cost geocoding/routing integration is approved post-hackathon.

---

## N. Credits and Acknowledgements

- **Developed by**: Solo developer for **AWS Winter Hacks 2026**
- **Additional Documentation**: [Architecture](docs/architecture.md) · [Database Design](docs/database-design.md) · [API Reference](docs/api-documentation.md) · [Testing Guide](docs/testing.md) · [Deployment Guide](docs/deployment.md)
- **AI-Assisted Development Disclosure**: Parts of code scaffolding, security/concurrency auditing, debugging, and documentation drafting were assisted using **ChatGPT**, **Claude**, and **Google Antigravity**. All application design decisions, code changes, testing, and validation checks were reviewed and verified by the developer.
