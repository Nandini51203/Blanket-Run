# Blanket Run Architecture

Built by **CodeOrbit** for **AWS Winter Hacks 2026**.

## System Overview

Blanket Run uses a decoupled serverless web architecture built around strict role-based access control and ACID inventory transactions:

```mermaid
flowchart LR
    User["Volunteer / Shelter / Hub / Admin Browser"] -->|"HTTPS"| Amplify["AWS Amplify Hosting\n(React + Vite + Tailwind)"]
    Amplify -->|"REST + Bearer JWT + Idempotency-Key"| APIGW["Amazon API Gateway\n(HTTP API v2)"]
    APIGW -->|"Event Payload"| Lambda["AWS Lambda\n(Node.js + AWS SDK v3)"]
    Lambda -->|"TransactWriteItems / Query / Update"| DDB["Amazon DynamoDB\n(BlanketRunTable + GSI1/2/3)"]

    LocalDev["Local Vite Dev Server\n(:5173)"] -.->|"Local HTTP (:4000)"| LocalServer["localServer.js\n(Invokes same Lambda handler)"]
    LocalServer -.->|"DB_ADAPTER=local"| LocalEngine["LocalDynamoDocumentClient\n(ACID TransactWrite + JSON store)"]
```

## Concurrency Control Sequence

When two volunteers click **Claim** on the same bundle simultaneously, Blanket Run guarantees exactly one winner without client-side locking assumptions:

```mermaid
sequenceDiagram
    participant VolA as Volunteer A
    participant VolB as Volunteer B
    participant API as Lambda (claimService)
    participant DB as DynamoDB (TransactWriteItems)

    VolA->>API: POST /api/v1/claims (bundleId, requirementId, Idempotency-Key)
    VolB->>API: POST /api/v1/claims (bundleId, requirementId, Idempotency-Key)
    API->>DB: TransactWriteItems [Condition: Bundle.status = Available AND Req.remaining >= qty]
    DB-->>API: Transaction Committed (Volunteer A)
    API-->>VolA: 201 Created (Claim + Delivery created)
    API->>DB: TransactWriteItems [Condition: Bundle.status = Available AND Req.remaining >= qty]
    DB-->>API: TransactionCanceledException (ConditionalCheckFailed)
    API-->>VolB: 409 Conflict ("This bundle has just been claimed by another volunteer...")
```
