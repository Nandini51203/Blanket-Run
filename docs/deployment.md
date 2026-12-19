# AWS Deployment, Production Mode & Cost Control Guide

> **Current Status**: Production AWS deployment has **NOT** been executed in this workspace. Do not deploy any AWS resources without explicit approval and after verifying your AWS account's current Free Tier eligibility and billing alarms.

---

## 1. Required AWS Resources & Purpose

| Service | Resource | Purpose |
|---|---|---|
| **AWS Amplify Hosting** | Static Web App (`amplify.yml`) | Builds and serves the React + Vite frontend (`frontend/dist`) over HTTPS |
| **Amazon API Gateway** | HTTP API (`BlanketRunHttpApi`) | Routes `/api/v1/*` requests to Lambda with `DefaultRouteSettings` throttling (`25` req/s, `50` burst) |
| **AWS Lambda** | `BlanketRunApiFunction` (Node.js 24.x ARM64) | Stateless business logic, JWT auth, RBAC, and DynamoDB transactions (packaged cleanly via `backend/.samignore`) |
| **Amazon DynamoDB** | `BlanketRunTable` (Single-Table + 3 GSIs) | Persistent ACID storage (`PROVISIONED` 5 RCU / 5 WCU each = 20 RCU / 20 WCU total, TTL on `ttl`, PITR off) |
| **AWS SSM Parameter Store** | `/blanket-run/prod/jwt-secret` (`SecureString`) | Stores the `>= 32`-character JWT signing secret using standard free SSM Parameter Store (`aws/ssm` key) |
| **Amazon CloudWatch Logs** | `ApiLogGroup` (7-day retention) | Structured Lambda logs created before Lambda (`DependsOn: ApiLogGroup`) and capped at 7 days |

---

## 2. Required Production Environment Variables

### Backend (Lambda / SAM)
- `NODE_ENV=production`
- `APP_MODE=production`
- `DB_ADAPTER=aws`
- `DYNAMODB_TABLE=BlanketRunTable`
- `AWS_REGION=ap-south-1` *(supplied automatically by Lambda; defaults to `ap-south-1` for local admin scripts)*
- `CORS_ORIGIN=https://<your-amplify-domain>` *(wildcard `*` is rejected in `APP_MODE=production`)*
- `JWT_SECRET_SSM_PARAM=/blanket-run/prod/jwt-secret` *(or direct `JWT_SECRET` for non-SSM CLI admin scripts)*

Startup fails immediately if `APP_MODE=production` is paired with `DB_ADAPTER=local`, wildcard `CORS_ORIGIN=*`, missing `DYNAMODB_TABLE`, or missing/weak JWT secret configuration.

### Frontend (Amplify Hosting)
- `VITE_APP_MODE=production`
- `VITE_API_BASE_URL=https://<api-gateway-id>.execute-api.ap-south-1.amazonaws.com/<stage>/api/v1`

---

## 3. JWT Secret Management (SSM Parameter Store SecureString)

Rather than storing the JWT signing key in CloudFormation parameters or plaintext Lambda environment variables:
1. Before `sam deploy`, create a **Standard** SSM Parameter Store `SecureString` parameter (free tier: up to 10,000 standard parameters with the default `aws/ssm` KMS key) in `ap-south-1`:
   ```bash
   aws ssm put-parameter \
     --region ap-south-1 \
     --name "/blanket-run/prod/jwt-secret" \
     --type "SecureString" \
     --value "<generate-a-random-secret-at-least-32-chars>"
   ```
2. Lambda receives only the parameter **name** (`JWT_SECRET_SSM_PARAM=/blanket-run/prod/jwt-secret`), reads and decrypts it once per cold start via `@aws-sdk/client-ssm` (`ssm:GetParameter`), and caches it in memory without logging.
3. Local demo development (`APP_MODE=demo`) continues to use local `JWT_SECRET` without requiring AWS SSM.

---

## 4. First-Administrator Bootstrap & Password Rotation

Production starts with an **empty database** and **no default admin account**. Self-registration as `admin` is permanently disabled.

Run the protected one-time bootstrap script from a trusted terminal with AWS credentials pointing to `BlanketRunTable` in `ap-south-1`:

```bash
# Option A: Interactive hidden password prompt (recommended — avoids shell history)
APP_MODE=production DB_ADAPTER=aws DYNAMODB_TABLE=BlanketRunTable AWS_REGION=ap-south-1 JWT_SECRET_SSM_PARAM=/blanket-run/prod/jwt-secret npm --prefix backend run bootstrap-admin

# Option B: Via environment variables (clear shell history / unset immediately after)
INITIAL_ADMIN_EMAIL=you@yourdomain.org INITIAL_ADMIN_PASSWORD='<12+-char-password>' INITIAL_ADMIN_NAME='Your Name' npm --prefix backend run bootstrap-admin
```

- Uses `crypto.scryptSync` password hashing.
- Never logs passwords or secrets.
- Enforces a singleton lock (`PK=SYSTEM#BOOTSTRAP, SK=ADMIN`) and checks existing admin users — attempting to run it a second time is rejected.

### Rotating the Administrator Password
1. Sign in as the administrator and open **Profile** (`/profile`) -> **Rotate Password** (`POST /api/v1/users/me/password`).
2. To rotate the JWT signing key, overwrite `/blanket-run/prod/jwt-secret` in SSM Parameter Store (`--overwrite`) and update Lambda configuration/redeploy to cycle cold containers.

---

## 5. Preventing Accidental Demo Seeding Against Production

- `backend/src/scripts/seed.js` explicitly checks `APP_MODE === 'demo'` AND `DB_ADAPTER === 'local'`.
- `backend/.samignore` excludes `src/scripts/`, `tests/`, `data/`, and `src/localServer.js` from the Lambda deployment package.
- Running `seed.js` against `APP_MODE=production` or `DB_ADAPTER=aws` immediately aborts with an error without modifying any table.

---

## 6. Capacity, Throttling, Free Tier & Cost Controls

Before creating any DynamoDB table or deploying the stack, check the AWS Billing Console -> Free Tier usage page:
- **Amazon DynamoDB (`PROVISIONED` 5 RCU / 5 WCU)**:
  - Base table (`5 RCU / 5 WCU`) + 3 GSIs (`5 RCU / 5 WCU` each) = **20 RCU / 20 WCU total**, staying within the AWS Always Free **25 RCU / 25 WCU** provisioned allowance and **25 GB** storage (assuming no other tables consume the remaining 5 RCU / 5 WCU).
  - **Transaction Throughput Caution**: A single `claimBundle` `TransactWriteItems` writes up to 9–10 items (~18–20 WCUs at 2x transactional cost). At `5 WCU`, occasional claims rely on DynamoDB's burst bucket; **do not rely on burst capacity for sustained high-frequency concurrent traffic**.
  - Point-in-Time Recovery (`PointInTimeRecoveryEnabled: false`) is disabled; TTL is enabled on `ttl`.
  - Both `template.yaml` and `initDynamoTable.js` enforce `PROVISIONED` mode so no production deployment path accidentally creates a `PAY_PER_REQUEST` table.
- **Amazon API Gateway (HTTP API)**:
  - `DefaultRouteSettings` sets `ThrottlingRateLimit: 25` requests/sec and `ThrottlingBurstLimit: 50`.
  - **Important**: Throttling limits request rate and protects downstream Lambda/DynamoDB from traffic bursts, **but throttling does not guarantee a hard spending cap**. Configure AWS Budgets alerts before deploying.
  - 12-month Free Tier includes 1,000,000 HTTP API calls/month for new AWS accounts; standard per-million pricing applies afterward.
- **AWS Lambda (`nodejs24.x`, `arm64`, `256` MB)**:
  - Always Free tier includes 1,000,000 requests and 400,000 GB-seconds/month.
  - Execution uses the Lambda IAM execution role (`dynamodb:GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query`, `ConditionCheckItem`, `DescribeTable`, and `ssm:GetParameter`). Note `infrastructure/iam/lambda-least-privilege-policy.json` is a standalone reference policy; SAM deploys the inline policy in `infrastructure/template.yaml`.
- **AWS Amplify Hosting**:
  - Free Tier includes limited build minutes and data transfer per month. Disable auto-branch creation and PR previews in Amplify Console so only the production branch builds.
- **Excluded Paid Services**: No NAT Gateway, VPC endpoints, RDS, ElastiCache, Bedrock, Transcribe, Cognito paid MAU tiers, Secrets Manager, Location Service, SES, or SNS SMS are used.

---

## 7. Manual Deployment & Live DynamoDB Verification (Only After Explicit Approval)

1. Create the SSM `SecureString` parameter `/blanket-run/prod/jwt-secret` in `ap-south-1`.
2. Build and deploy the SAM stack:
   ```bash
   sam build --template-file infrastructure/template.yaml
   sam deploy --guided --region ap-south-1 --parameter-overrides EnvironmentName=prod DynamoTableName=BlanketRunTable FrontendOrigin=https://<your-amplify-domain> JwtSecretSsmParam=/blanket-run/prod/jwt-secret
   ```
3. Verify live AWS DynamoDB connectivity, CRUD, persistence, and concurrent `TransactWriteItems`:
   ```bash
   APP_MODE=production DB_ADAPTER=aws DYNAMODB_TABLE=BlanketRunTable AWS_REGION=ap-south-1 JWT_SECRET_SSM_PARAM=/blanket-run/prod/jwt-secret npm --prefix backend run verify-aws-db
   ```
   And verify `GET /api/v1/health` returns `200 OK` (`status: "healthy"`) and admin-authenticated `GET /api/v1/health/db` reports `GSI1/GSI2/GSI3: "ACTIVE"`.
4. Bootstrap the first administrator:
   ```bash
   APP_MODE=production DB_ADAPTER=aws DYNAMODB_TABLE=BlanketRunTable AWS_REGION=ap-south-1 JWT_SECRET_SSM_PARAM=/blanket-run/prod/jwt-secret npm --prefix backend run bootstrap-admin
   ```
5. Connect your repository in AWS Amplify Hosting (`main` branch only), set `VITE_APP_MODE=production` and `VITE_API_BASE_URL` to the `ApiBaseUrl` output, and confirm `FrontendOrigin` matches the live Amplify URL.
