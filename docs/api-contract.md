# Internal API contract (frontend ↔ backend)

All JSON fields are camelCase. Money is a decimal **string** (`"1234.50"`), timestamps are ISO 8601 UTC, ids are UUID strings. Enum literals are those in `CLAUDE.md` section 5.

## Errors (RFC 7807, `application/problem+json`)

```json
{"type":"urn:orderhub:conflict","title":"Conflict","status":409,"detail":"…","code":"conflict","errors":[{"field":"reason","message":"…"}]}
```

`errors` is optional. Codes: `unauthenticated` 401, `forbidden` 403, `csrf_failed` 403, `not_found` 404, `conflict` 409, `invalid_state_transition` 409, `wrong_ean` 409, `quantity_exceeded` 409, `weight_deviation` 409, `wrong_carrier` 409, `cod_token_invalid` 410, `validation_failed` 422, `rate_limited` 429. The client maps `code` to a translated message and does not display `detail`.

## Auth

The session is an HttpOnly cookie. Every `POST`/`PUT`/`PATCH` by a signed-in user needs the header `X-CSRF-Token` (value from login or `me`). Login itself needs none.

| Call | Body | Response |
|---|---|---|
| `POST /api/auth/login` | `{email, password}` | `Session` |
| `GET /api/auth/me` | | `Session` (401 when signed out) |
| `POST /api/auth/logout` | | 204 |

`Session = {user: {id, fullName, email, role}, csrfToken}`

Roles: `ORDER_MANAGER` → exceptions, orders, KPI. `SKLADNIK` → warehouse only. `ADMIN` → admin, plus orders, KPI and read-only exceptions.

## Public COD page

`GET /api/cod/confirm/{token}` (preview, changes nothing) and `POST /api/cod/confirm/{token}` (confirm, no CSRF) both return `{orderNumber, amount, expiresAt}`, or 410 `cod_token_invalid`.

## Order Manager

`Page<T> = {items: T[], total, page, pageSize}`; query `page` (from 1) and `pageSize` (default 50, max 100).

| Call | Body | Response |
|---|---|---|
| `GET /api/exceptions?page&pageSize` | | `Page<ExceptionRow>`, open ones only, oldest first |
| `GET /api/exceptions/{id}` | | `ExceptionDetail` |
| `POST /api/exceptions/{id}/claim` | `{version}` | `ExceptionDetail`; 409 if someone else was faster |
| `POST /api/exceptions/{id}/release` | | `ExceptionDetail` ("Return to Queue") |
| `POST /api/exceptions/{id}/contacts` | `{channel: "PHONE"\|"EMAIL", outcome, note}` | `ExceptionDetail` |
| `POST /api/exceptions/{id}/approve` | | `ExceptionDetail` |
| `POST /api/exceptions/{id}/reject` | `{reason}` | `ExceptionDetail`; 422 with field `reason` when blank |
| `GET /api/orders?status&paymentMethod&dateFrom&dateTo&search&page&pageSize` | dates `YYYY-MM-DD` (Prague days, inclusive) | `Page<OrderRow>`, newest first |
| `GET /api/orders/{id}` | | `OrderDetail` |
| `GET /api/orders/{id}/invoice.pdf` | | PDF, 404 before delivery |
| `GET /api/kpi?dateFrom&dateTo` | | `Kpi` |

Contact, release, approve and reject require that the caller has claimed the exception (otherwise 409).

```ts
ExceptionRow = {id, orderId, orderNumber, totalAmount, riskScore: number|null, exceptionType, status,
  assigneeId: string|null, assigneeName: string|null, createdAt, slaDueAt, slaBreached: boolean, version: number}
ExceptionDetail = ExceptionRow & {
  rejectionReason: string|null, resolvedAt: string|null,
  contacts: {channel, outcome, note, timestamp, author}[],
  integrationErrors: {jobType, lastError: string|null, attempts}[],
  order: OrderDetail,
  customerHistory: {completedOrders: number, unclaimedCod12m: number, isBlacklisted: boolean}}
OrderRow = {id, orderNumber, eshopOrderId, status, cancelReason: string|null, paymentMethod,
  routingPath: string|null, totalAmount, carrierCode, customerName, createdAt}
OrderDetail = OrderRow & {
  isLimitedDrop: boolean,
  customer: {firstName, lastName, email, phone},
  shippingAddress: Address, billingAddress: Address,
  items: {id, sku, ean, name, location, quantity, unitPrice, scannedQuantity}[],
  payments: {id, paymentType, amount, status, externalId, receivedAt}[],
  risk: {score, routingPath, rulesVersion, appliedRules: {code, description, points}[]} | null,
  shipment: {carrierCode, trackingNumber: string|null, status, labelPrinted, handedOverAt: string|null, deliveredAt: string|null} | null,
  invoiceNumber: string|null,
  notifications: {id, channel, templateCode, recipient, status, errorDetail: string|null, sentAt}[],
  history: {occurredAt, action, oldStatus: string|null, newStatus: string|null, actor: string}[]}
Address = {street, city, postalCode, country}
Kpi = {totalRouted: number, stpPercent: number, smsPercent: number, exceptionPercent: number,
  averageLeadTimeMinutes: number|null, handedOverCount: number,
  daily: {date, stp: number, sms: number, exception: number}[]}
```

Lead time runs from order creation to handover to the carrier.

## Warehouse (`SKLADNIK`)

| Call | Body | Response |
|---|---|---|
| `GET /api/warehouse/picking/next?after={orderId}` | | `PickingOrder` or 204. Oldest `V_PRIPRAVE` order; `after` skips to the following one |
| `POST /api/warehouse/picking/{orderId}/scan` | `{ean}` | `PickingOrder`; `wrong_ean`, `quantity_exceeded` |
| `POST /api/warehouse/picking/{orderId}/complete` | | 204; 409 when incomplete |
| `POST /api/warehouse/picking/{orderId}/missing` | `{itemId}` | 204, the order leaves the picking list |
| `GET /api/warehouse/packing/{orderNumber}` | | `PackingOrder` |
| `POST /api/warehouse/packing/{orderId}` | `{packagingType, weightG, confirmDeviation: boolean}` | `PackingOrder`; `weight_deviation` when over 20 % and not confirmed |
| `POST /api/warehouse/packing/{orderId}/reprint` | | `PackingOrder` |
| `GET /api/warehouse/handover/{carrierCode}` | | `Parcel[]`, all `PRIPRAVENA` parcels |
| `POST /api/warehouse/handover/{carrierCode}/scan` | `{trackingNumber}` | `Parcel`; `wrong_carrier`, `not_found`. Changes nothing |
| `POST /api/warehouse/handover/{carrierCode}/confirm` | `{trackingNumbers: string[]}` | `{protocolId, count}` |
| `GET /api/warehouse/handover/protocols/{protocolId}.pdf` | | PDF |
| `GET /api/warehouse/returns` | | `ReturnOrder[]`, all `VRACENA` orders |
| `POST /api/warehouse/returns/scan` | `{code}` tracking or order number | `ReturnOrder`. Returns `needsManualIntake: true` while still `PREDANA_DOPRAVCI` |
| `POST /api/warehouse/returns/{orderId}/manual-intake` | | `ReturnOrder`, now `VRACENA` |
| `POST /api/warehouse/returns/{orderId}/inspect` | `{items: {itemId, undamaged, damaged}[]}` | 204; counts must add up to the quantity of every item |

```ts
PickingOrder = {orderId, orderNumber, createdAt, isLimitedDrop, items: {id, sku, ean, name, location, quantity, scannedQuantity}[], waitingCount: number}
PackingOrder = {orderId, orderNumber, orderStatus, carrierCode, expectedWeightG, packagingType: string|null, weightG: number|null,
  trackingNumber: string|null, labelState: "NOT_PACKED"|"WAITING_FOR_LABEL"|"PRINTING"|"PRINTED"|"PRINT_FAILED",
  items: {sku, name, quantity}[]}
Parcel = {orderId, orderNumber, trackingNumber, carrierCode, weightG: number|null, codAmount: string|null}
ReturnOrder = {orderId, orderNumber, trackingNumber: string|null, orderStatus, paymentMethod, needsManualIntake: boolean,
  items: {id, sku, ean, name, quantity}[]}
```

`PickingOrder.items` is not guaranteed to be sorted: the Presenter sorts by `location`.

## Administration (`ADMIN`)

| Call | Body | Response |
|---|---|---|
| `GET /api/admin/config` | | `Config` |
| `PUT /api/admin/config/rules/{code}` | `{points, isActive, parameter: object\|null}` | `Config` |
| `PUT /api/admin/config/settings` | `Settings & {rulesVersion}`, the version the form was loaded with | `Config`, `409 conflict` when it is outdated |
| `GET /api/admin/audit?entityName&search&page&pageSize` | `search` = order number or entity id | `Page<AuditRow>`, oldest first when `search` is set, otherwise newest first |

```ts
Config = {rulesVersion: number, rules: {code, description, points, isActive, parameter: object|null}[], settings: Settings}
Settings = {thresholdSms, thresholdException, tm01Minutes, tm02Minutes, tm03WorkHours,
  workingHours: {days: number[] /* 0 = Monday */, start: "HH:MM", end: "HH:MM"},
  blacklist: {emails: string[], phones: string[]}}
AuditRow = {id, occurredAt, actorType: "USER"|"SYSTEM", actorName: string|null, entityName, entityId, action,
  oldValue: object|null, newValue: object|null, correlationId: string|null}
```

Rule parameters: `R2a {min, max}`, `R2b {above}` (decimal strings), `R6 {domains: string[]}`, others `null`.
