# Blanket Run REST API v1 Documentation

Base URL (Local): `http://localhost:4000/api/v1`

All responses share a consistent envelope:
```json
{ "success": true, "...data" }
```
Errors return:
```json
{
  "success": false,
  "error": { "code": "CONFLICT", "message": "..." }
}
```

## Public & Auth Endpoints
- `GET /health` — Public health & database connectivity check (`200` healthy, `503` unhealthy without exposing internal table names, region, or AWS error codes).
- `GET /health/db` *(Admin)* — Detailed database connectivity and schema health diagnostics (`tableName`, `region`, `tableStatus`, `billingMode`, `GSI1`/`GSI2`/`GSI3` status).
- `GET /public/impact` — Live coordination counters (labeled demonstration data in demo mode).
- `GET /platform/status` — Current operational mode (`demo` or `production`) & announcement.
- `POST /auth/register` — Register `volunteer`, `collection_point`, or `shelter` (`admin` blocked).
- `POST /auth/login` — Authenticate and receive HS256 JWT.
- `POST /auth/demo-login` *(Demo Mode Only)* — One-click sample account login (returns `403` in production mode).

## Users & Organizations
- `GET /users/me` — Current authenticated user profile.
- `PATCH /users/me` — Update own profile details.
- `GET /users` *(Admin)* — Paginated list of users.
- `PATCH /users/{id}` *(Admin)* — Suspend/reactivate or adjust role.
- `POST /collection-points`, `GET /collection-points`, `GET /collection-points/{id}`, `PATCH /collection-points/{id}`
- `POST /shelters`, `GET /shelters`, `GET /shelters/{id}`, `PATCH /shelters/{id}`

## Donations, Inventory & Bundles
- `POST /donations` *(Collection Point / Admin)* — Record incoming items.
- `GET /donations` — List donations (filterable by `collectionPointId`, `category`, `status`).
- `PATCH /donations/{id}` *(Collection Point / Admin)* — Update stock or mark damaged/unusable quantity.
- `GET /inventory` — Category breakdown + recent `InventoryMovement` ledger.
- `POST /bundles` *(Collection Point / Admin)* — Atomically pack available donation stock into a bundle.
- `GET /bundles`, `GET /bundles/{id}`, `PATCH /bundles/{id}`

## Shelter Requirements
- `POST /requirements` *(Shelter / Admin)* — Create prioritized winter need.
- `GET /requirements`, `GET /requirements/{id}`
- `PATCH /requirements/{id}` *(Shelter / Admin)* — Update requirement (protects committed claims + deliveries).
- `POST /requirements/{id}/cancel` *(Shelter / Admin)* — Cancel requirement and safely release unpicked claims.

## Claims, Pickups & Deliveries
- `POST /claims` *(Volunteer)* — Atomically claim a bundle (`Idempotency-Key` header supported). Returns `201 Created`, `200 OK` on idempotent replay, or `409 Conflict` if claimed concurrently.
- `GET /claims`, `GET /claims/{id}`
- `POST /claims/{id}/cancel` *(Volunteer / Admin)* — Release claim before pickup.
- `POST /pickups/{id}/confirm` — Collection Point confirms `handover`, Volunteer confirms `pickup`.
- `POST /deliveries/{id}/confirm` — Volunteer confirms `deliver`, Shelter/Admin confirms `verify`.
- `GET /deliveries` — Scoped delivery tracking list.

## Notifications, Activity & Dashboards
- `GET /notifications`, `PATCH /notifications/{id}/read`
- `GET /activity`
- `GET /admin/overview`, `PATCH /admin/platform-status`, `POST /admin/discrepancies/resolve`
- `GET /dashboards/collection-point`, `GET /dashboards/shelter`, `GET /dashboards/volunteer`
