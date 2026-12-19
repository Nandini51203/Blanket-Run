# Blanket Run Infrastructure

This directory defines the AWS deployment templates for **Blanket Run** using minimal, free-tier-conscious services in `ap-south-1` (Mumbai):

- **AWS Amplify Hosting** (`../amplify.yml`): Hosts the static Vite + React SPA.
- **Amazon API Gateway (HTTP API v2)** (`template.yaml`): Routes `/api/v1/*` requests to Lambda with conservative `DefaultRouteSettings` throttling (`ThrottlingRateLimit: 25`, `ThrottlingBurstLimit: 50`).
- **AWS Lambda (Node.js 24.x ARM64)** (`template.yaml` + `../backend/.samignore`): Executes stateless business logic (`backend/src/handlers/apiHandler.js`). Reads the JWT signing key from **SSM Parameter Store (`SecureString`)** via `JWT_SECRET_SSM_PARAM` using the Lambda execution role.
- **Amazon DynamoDB (Single-Table Design, `BlanketRunTable`)**: Uses `PROVISIONED` capacity (`5 RCU / 5 WCU` on base table + `GSI1`/`GSI2`/`GSI3` = `20 RCU / 20 WCU` total), TTL enabled on `ttl`, and PITR disabled.
- **Amazon CloudWatch Logs (`ApiLogGroup`)**: Created before Lambda (`DependsOn: ApiLogGroup`) with `RetentionInDays: 7`.

## IAM Policy Note
- SAM deployments use the **inline execution-role policy** defined directly on `BlanketRunApiFunction` inside `infrastructure/template.yaml` (`dynamodb:GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query`, `ConditionCheckItem`, `DescribeTable`, plus scoped `ssm:GetParameter`).
- `infrastructure/iam/lambda-least-privilege-policy.json` is maintained as a standalone reference policy aligned with `BlanketRunTable` and `/blanket-run/*` SSM parameters if you create an execution role manually outside SAM.
- DynamoDB `TransactWriteItems` is authorized by AWS IAM via the underlying item-level actions (`PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem`), not a separate `TransactWriteItems` IAM action.

## Cost Control Notes
- **No NAT Gateway, VPC, RDS, ElastiCache, Bedrock, Transcribe, Secrets Manager, or paid Maps/SMS/Email services.**
- API Gateway throttling (`25` req/s, `50` burst) limits traffic rate, **but does not guarantee a spending cap**. Configure AWS Budgets alerts before deploying.
- Review [docs/deployment.md](../docs/deployment.md) and verify your AWS account's current Free Tier status before running `sam deploy`.
