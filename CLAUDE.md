# CLAUDE.md — Architectural & Implementation Specification for OrderHub

This document is the **Single Source of Truth** for building, testing, and verifying the **OrderHub** web application using **Claude Code**. Follow every architectural, domain, security, concurrency, and verification rule below without exception.

---

## 1. Claude Code Execution Protocol (Operating Rules)

1. **Strict Phase-by-Phase Execution:** Follow **Section 11 (Phase 0 through Phase 7)** sequentially. Never advance to the next phase until the current phase's **Verification Gate** passes completely (all linters, static type checks, and automated tests exit with code `0`).
2. **100% Local Execution — NO Docker and NO Redis:**
   - Run natively on macOS using a local **PostgreSQL 16+** server, **Python 3.12+** (`uv` or `venv`), and **Node.js 20+** (`npm`).
   - Do **not** require `Dockerfile`, `docker-compose.yml`, or Redis to run or test the system.
   - Durable timers (`TM-01`, `TM-02`, `TM-03`), the transactional outbox, and external integration retries must run directly on **PostgreSQL** (`SELECT ... FOR UPDATE SKIP LOCKED`) via an async Python worker process.
3. **Test-Driven Integration Verification (No Fake UI Simulators):**
   - Do **not** build artificial "dev simulator panels" into the web UI.
   - Verify all external interfaces (`IF-01` through `IF-08`), `HMAC-SHA256` webhook signatures, HTTP `503` retry flows, timer expirations, and 50-thread concurrency **exclusively via automated tests (`pytest`, `Vitest`, `Playwright`)** backed by clean `Ports & Adapters` interfaces.
4. **Strict Client–Server + MVP (Model–View–Presenter) Architecture:**
   - **Frontend:** React `View` components must be 100% passive/stateless presentation components. Calling `fetch`/API clients or computing domain/UI business rules inside React `View` components is strictly forbidden. All screen state, formatting, validation, and user-event handling belong in pure TypeScript `Presenter` classes (unit-tested in `Vitest` without rendering a DOM).
   - **Backend:** Writing raw SQL queries or domain state transitions directly inside FastAPI route handlers is strictly forbidden.
5. **Code & Localization Standards:**
   - **Source Code, Database Schema & REST JSON Fields:** 100% clean English identifiers (`Order`, `StockItem`, `RiskAssessment`, `eshopOrderId`), while preserving exact analytical enum literals (or 1:1 mapped enum constants — see Section 5) so every acceptance test `AC-01.1` through `AC-37.1` is 100% traceable.
   - **UI, PDF Documents & Customer Notifications Locale (`NFR-11`):** Primary UI and customer notifications must support Czech (`cs-CZ`, currency formatted as `1 234,50 Kč`, timezone `Europe/Prague`; store all timestamps in PostgreSQL as UTC `TIMESTAMPTZ`), structured through a clean translation dictionary (`i18n/cs.ts` + `i18n/en.ts`) so switching or inspecting in Czech/English is trivial.
   - **Zero Type Escapes:** No `any` or `@ts-ignore` in TypeScript (`"strict": true`, `"noUncheckedIndexedAccess": true`). No untyped functions in Python (`mypy --strict` / `pyright`). Use `decimal.Decimal` for all monetary amounts — never `float`.
6. **Progress Tracking:** Check off (`[x]`) each acceptance criterion in **Section 12** only after its corresponding automated test is implemented and passing.

### Quick Project Commands (Configure in `Makefile` / `package.json` in Phase 0)

```bash
# Backend (inside backend/)
uv run alembic upgrade head
uv run python -m scripts.seed_dev_data
uv run uvicorn app.main:app --reload --port 8000
uv run python -m app.worker                  # Standalone PostgreSQL outbox & timer worker
uv run ruff check . && uv run mypy app
uv run pytest -q                             # Unit, integration, and 50-worker concurrency tests

# Frontend (inside frontend/)
npm run dev                                  # Vite dev server on port 5173
npm run typecheck                            # tsc --noEmit
npm run lint                                 # eslint
npm run test -- --run                        # Vitest unit tests for Presenters & Models
npm run test:e2e                             # Playwright end-to-end tests
```

---

## 2. Business Context, Problem Statement (`AS-IS` → `TO-BE`) & Scope

### 2.1 Problem Being Solved
A merchandise e-shop (t-shirts, hoodies sizes S–XXL, limited edition drops, accessories) processes ~600 orders/month (~50% online payment, ~50% Cash-on-Delivery / COD) from its own warehouse. In the legacy `AS-IS` process, average order fulfillment took **6.5 hours** and process inefficiency cost **63,560 CZK/month** due to four root causes:
1. **Manual order verification & stock-outs during drops (5% cancellations):** No real-time API or stock reservation on order intake; availability was checked hours later or via informal chat workarounds.
2. **Batch warehouse handoffs twice a day (3.5 h average wait) & paper picking lists:** Severe queuing delays and manual paperwork.
3. **Picking errors across S–XXL variants/motifs (3% return claims) & manual carrier address retyping:** Visual-only checks without EAN barcodes or shelf location codes.
4. **Unclaimed COD shipments (8% of COD orders returned):** No risk triage, no COD confirmation step for medium-risk orders, and no tracking of customer COD return history.

### 2.2 Target `TO-BE` Goals & KPIs
**OrderHub** automates and orchestrates the target `TO-BE` fulfillment workflow from order intake to delivery confirmation and invoicing (or return restocking):
- **Order Lead Time:** Reduced from `6.5 h` to **≤ 1.45 h** during working hours.
- **Straight-Through Processing (STP):** Increased from `0%` to **≥ 90%** of orders requiring zero Order Manager intervention (~7% automated SMS/email COD confirmation, ~3% manual Order Manager exception review).
- **Stock-out Rate:** ≤ 0.3% | **Picking Error Rate:** ≤ 0.2% | **COD Unclaimed Rate:** ≤ 3.0%.

### 2.3 System Boundaries (In-Scope vs. Out-of-Scope)
- **IN-SCOPE:**
  - Internal web application for 3 authenticated roles: `ORDER_MANAGER`, `SKLADNIK` (Warehouse Worker — keyboard & barcode-scanner terminal), and `ADMIN` (E-shop Manager / Administrator).
  - Public single-use token confirmation page & API for COD verification (`/cod/confirm/{token}`).
  - REST & webhook interfaces (`IF-01` through `IF-08`), atomic multi-item stock reservation, configurable Risk Engine (`R1–R7`), durable timers (`TM-01..03`), PDF generation (invoices & carrier handover protocols), immutable audit trail, and KPI dashboard.
- **OUT-OF-SCOPE (Won't Have):**
  - Public e-shop storefront (product catalog, shopping cart, checkout).
  - Supplier procurement & inbound goods receipt (system operates on seeded/initial stock and processed returns).
  - Customer self-service portal and customer-initiated order cancellation (`FR-38` is **W — Won't Have** and **must not** be implemented).

### 2.4 Mandatory Fixes to Original `TO-BE` BPMN Model Defects
Incorporate these five analytical corrections when implementing the workflow:
1. **Exclusive Post-Handover Gateway (`T13`):** After `PREDANA_DOPRAVCI` (handed over to carrier), the order waits exclusively (Event-Based Gateway semantics) for **either** `DELIVERED` (`E06` → `DORUCENA`) **or** `RETURNED` (`E07` → `VRACENA`), never both in parallel.
2. **Late Payment After 30-Minute Timeout (`FR-07`):** If a payment webhook (`IF-02`) arrives for an order already canceled (`ZRUSENA`), do **not** reopen the order — automatically trigger a refund via `IF-02` and record the payment as `REFUNDOVANA`.
3. **SMS/Email Verification Applies Strictly to COD (`FR-09`, `AC-09.3`):** An order scoring `40–69` with `ONLINE` payment (already paid) routes directly to `STP` (`SCHVALENA_K_PRIPRAVE`), never to COD verification.
4. **Missing Physical Item on Warehouse Shelf (`FR-37`):** If a warehouse worker cannot find a reserved item at its shelf location during picking, reporting "Missing Item" pauses the order and creates a `CHYBI_ZBOZI` exception for the Order Manager.
5. **Physical Return Arriving Before Carrier Webhook (`UC-05 alt 2a`):** If a returned parcel is scanned at the warehouse while still in `PREDANA_DOPRAVCI` (delayed `RETURNED` webhook), allow manual return intake with a mandatory audit record and idempotently ignore the late webhook when it eventually arrives.

---

## 3. Architecture: Client–Server + Model–View–Presenter (MVP)

The system consists of a stateless **FastAPI REST Server + PostgreSQL Async Worker** and a **React/TypeScript SPA Client**, enforcing strict **Model–View–Presenter (MVP)** separation of concerns.

```mermaid
flowchart LR
    subgraph Client["Frontend SPA (React + TS + Tailwind + Custom CSS)"]
        View["View (Passive TSX + Tailwind/CSS)"]
        Pres["Presenter (Pure TS Class + usePresenter Hook)"]
        Mod["Model (Typed API Repositories + Domain DTOs)"]
        View -- "UI Events (onScan, onApprove)" --> Pres
        Pres -- "Immutable ViewState (formatted CZK, alerts)" --> View
        Pres -- "Async Commands / Queries" --> Mod
        Mod -- "Typed DTOs / RFC 7807 Errors" --> Pres
    end

    subgraph Server["Backend (Python 3.12 + FastAPI + PostgreSQL 16)"]
        Router["FastAPI Routers (Auth, RBAC, Raw-Body HMAC)"]
        UseCase["Use-Cases & Service Tasks (T01-T15)"]
        Domain["Domain Model (16 Entities, State Machine, Risk R1-R7)"]
        SrvPres["Server Presenters (Pydantic v2 ViewModels, PDF, RFC 7807)"]
        Outbox["PostgreSQL Outbox & Durable Timers (SKIP LOCKED)"]
        Router --> UseCase
        UseCase --> Domain
        UseCase --> Outbox
        Domain --> SrvPres
        SrvPres --> Router
    end

    Mod <-->|"JSON / HttpOnly Cookie + X-CSRF-Token"| Router
```

### 3.1 Monorepo Directory Structure

```text
orderhub/
├── CLAUDE.md
├── Makefile
├── backend/
│   ├── pyproject.toml
│   ├── alembic.ini
│   ├── alembic/versions/
│   ├── app/
│   │   ├── main.py                  # FastAPI app factory, middleware, security headers
│   │   ├── worker.py                # Async PostgreSQL SKIP LOCKED scheduler & outbox worker
│   │   ├── config.py                # Pydantic Settings (.env)
│   │   ├── domain/                  # MODEL (Pure domain logic, zero HTTP/ORM coupling)
│   │   │   ├── enums.py             # Order states, roles, exception & payment enums
│   │   │   ├── state_machine.py     # Explicit 15-state transition matrix for Order
│   │   │   ├── risk_engine.py       # Pure R1–R7 risk calculation + explainability breakdown
│   │   │   ├── business_hours.py    # Working-hours SLA calculator (Europe/Prague)
│   │   │   └── exceptions.py        # Domain-level error types
│   │   ├── db/                      # MODEL (Persistence & concurrency locking)
│   │   │   ├── session.py           # AsyncEngine, async_sessionmaker
│   │   │   ├── models.py            # 16 SQLAlchemy 2.0 ORM entities + system tables
│   │   │   └── repositories/        # Atomic repositories (FOR UPDATE, gapless sequences)
│   │   ├── ports/                   # typing.Protocol interfaces for IF-02, IF-03, IF-05, IF-07, IF-08
│   │   ├── adapters/                # Local/production & deterministic test adapters
│   │   ├── services/                # Application Use-Cases & Service Tasks (T01–T15, UC-01–UC-05)
│   │   ├── presenters/              # SERVER PRESENTER (Domain -> Pydantic DTOs, PDF, ISDOC, RFC 7807)
│   │   └── api/                     # Thin FastAPI routers + dependencies (Auth, RBAC, HMAC, CSRF)
│   ├── scripts/
│   │   └── seed_dev_data.py         # Deterministic seed (merch SKUs/EAN-13, rules R1-R7, 3 role users)
│   └── tests/
│       ├── unit/                    # State machine, Risk R1-R7, SLA calendar, Presenters
│       ├── integration/             # AC-01.1 through AC-37.1 against real PostgreSQL test DB
│       └── concurrency/             # NFR-02 (50 concurrent orders), G05 parallel join race test
└── frontend/
    ├── package.json
    ├── tsconfig.json                # "strict": true, "noUncheckedIndexedAccess": true
    ├── vite.config.ts
    ├── src/
    │   ├── styles/
    │   │   ├── tokens.css           # Custom CSS variables (semantic status colors, SLA, high-contrast warehouse)
    │   │   ├── scanner.css          # Hardware-accelerated barcode scan flash animations (< 500 ms)
    │   │   ├── print.css            # @media print rules for handover protocols & label previews
    │   │   └── index.css            # Tailwind directives + custom CSS layer imports
    │   ├── i18n/                    # Czech (default per NFR-11) + English UI dictionaries
    │   ├── models/                  # FRONTEND MODEL (DTO types, HTTP repositories, HID Scanner, WebAudio)
    │   ├── presenters/              # FRONTEND PRESENTER (Pure TS Presenter classes + usePresenter hook)
    │   ├── views/                   # FRONTEND VIEW (Stateless, passive React TSX components)
    │   └── router/                  # Role-guarded routes (ORDER_MANAGER, SKLADNIK, ADMIN, public COD)
    └── tests/
        ├── presenters/              # Vitest unit tests for every Presenter (no DOM rendering)
        └── e2e/                     # Playwright tests for UC-01 through UC-05
```

### 3.2 Strict Frontend MVP Contract
Every screen must be split into three decoupled layers:
1. **`Model` (`src/models/pickingModel.ts`)**: Executes typed HTTP calls, handles CSRF headers and RFC 7807 error parsing, and exposes domain data methods.
2. **`Presenter` (`src/presenters/PickingPresenter.ts`)**:
   - Extends `BasePresenter<TViewState>` (see Section 13.1). Accepts its `Model` (and optional ports such as `AudioFeedbackPort`) via constructor injection for effortless mocking.
   - Owns **all presentation & workflow logic**: sorting picking items by shelf location, validating scanned EAN-13 codes, tracking `scannedQuantity / quantity`, computing the ±20% packing weight deviation warning (`FR-25`), formatting currency (`1 234,50 Kč`), and managing loading/error banners.
   - **Must never import `react` or `react-dom`!** Bind to React exclusively via the generic `usePresenter(factory)` hook (`useSyncExternalStore`).
3. **`View` (`src/views/warehouse/PickingView.tsx`)**:
   - Receives only `props: IPickingViewProps` (`state` + action callbacks `onScanEan`, `onReportMissing`, `onComplete`).
   - Styled with **Tailwind CSS** utilities combined with **custom CSS** classes/variables from `tokens.css`, `scanner.css`, and `print.css`. Contains zero API calls and zero business calculations.

---

## 4. Technology Stack

- **Backend:** Python 3.12+, FastAPI, Pydantic v2 (`ConfigDict(extra="forbid", str_strip_whitespace=True)`), SQLAlchemy 2.0 (`AsyncSession`, `asyncpg`), Alembic, `pwdlib[argon2]` (Argon2id), `PyJWT` / signed session tokens, `structlog`, PDF generation (`reportlab` or `weasyprint`), Jinja2 notification templates, ISDOC XML invoice builder.
- **Database (Local, No Docker):** PostgreSQL 16+ (`orderhub_dev` for development and an isolated `orderhub_test` database for `pytest`).
- **Frontend:** TypeScript 5.x (`strict`), React 19, Vite, React Router v7, Tailwind CSS + custom modular CSS (`tokens.css`, `scanner.css`, `print.css`).
- **Quality & Testing:** `pytest`, `pytest-asyncio`, `httpx` (`ASGITransport`), `ruff`, `mypy --strict`, `Vitest`, `Playwright`.

---

## 5. Data Model (16 Domain Entities + System Tables) & State Machine

All domain entities use `id: UUID` as Primary Key (except `StockItem` keyed by `product_id` and `RiskRule` keyed by `code`). All monetary columns use `NUMERIC(10, 2)` in `CZK`. To preserve 100% 1:1 traceability with the analytical specification and acceptance criteria (`AC-01.1` through `AC-37.1`), keep the exact canonical enum values specified below.

### 5.1 Complete Mapping of All 16 Domain Entities

| Analytical Entity | PostgreSQL Table (`SQLAlchemy`) | Required Columns, Types & Database Constraints (`CHECK` / `UNIQUE`) |
| :--- | :--- | :--- |
| **Customer** (`Zakaznik`) | `customers` | `id` (UUID PK), `email` (VARCHAR(254) UNIQUE), `phone` (VARCHAR(16), E.164 format `+420...`), `first_name` (VARCHAR(100)), `last_name` (VARCHAR(100)), `completed_orders_count` (INT ≥ 0, default 0 — Rule `R1`), `unclaimed_cod_12m_count` (INT ≥ 0, default 0 — Rule `R4`, updated by `T15`), `is_blacklisted` (BOOL default false — Rule `R7`), `last_order_at` (TIMESTAMPTZ nullable), `anonymized_at` (TIMESTAMPTZ nullable), `created_at` (TIMESTAMPTZ). |
| **Order** (`Objednavka`) | `orders` | `id` (UUID PK), `order_number` (VARCHAR(16) UNIQUE, format `YYYY-NNNNNN`), `eshop_order_id` (VARCHAR(128) UNIQUE — `IF-01` idempotency), `customer_id` (UUID FK → `customers`), `status` (ENUM — 15 states below), `cancel_reason` (ENUM nullable: `NEDOSTUPNOST`, `NEZAPLACENO`, `NEPOTVRZENA_DOBIRKA`, `ZAMITNUTO_OM`), `payment_method` (ENUM: `ONLINE`, `DOBIRKA`), `routing_path` (ENUM nullable: `STP`, `SMS`, `VYJIMKA`), `total_amount` (NUMERIC(10,2) > 0), `shipping_address` (JSONB: `{street, city, postal_code, country}`, 5-digit Czech ZIP), `billing_address` (JSONB), `carrier_code` (ENUM: e.g. `PPL`, `ZASILKOVNA`, `DPD`), `is_limited_drop` (BOOL default false), `created_at`, `updated_at` (TIMESTAMPTZ). Index: `(status, created_at)`. |
| **OrderItem** (`PolozkaObjednavky`) | `order_items` | `id` (UUID PK), `order_id` (UUID FK → `orders`), `product_id` (UUID FK → `products`), `quantity` (INT > 0), `unit_price` (NUMERIC(10,2) ≥ 0), `scanned_quantity` (INT default 0, `CHECK (scanned_quantity >= 0 AND scanned_quantity <= quantity)`). |
| **Product** (`Produkt`) | `products` | `id` (UUID PK), `sku` (VARCHAR(64) UNIQUE), `ean` (VARCHAR(13) UNIQUE, valid 13-digit EAN-13), `name` (VARCHAR(200)), `weight_g` (INT > 0 — used in `FR-22`, `FR-25`), `location` (VARCHAR(32), e.g. `A-01-03`), `is_active` (BOOL default true). |
| **StockItem** (`Zasoba`) | `stock_items` | `product_id` (UUID PK & FK → `products`, 1:1), `on_hand` (INT ≥ 0), `reserved` (INT ≥ 0), `version` (INT ≥ 1, optimistic concurrency version). **DB Constraint:** `CHECK (on_hand >= 0 AND reserved >= 0 AND reserved <= on_hand)`. Derived `available = on_hand - reserved`. |
| **Reservation** (`Rezervace`) | `reservations` | `id` (UUID PK), `order_id` (UUID FK → `orders`), `product_id` (UUID FK → `products`), `quantity` (INT > 0), `status` (ENUM: `AKTIVNI`, `UVOLNENA`, `SPLNENA`), `created_at`, `updated_at` (TIMESTAMPTZ). |
| **Payment** (`Platba`) | `payments` | `id` (UUID PK), `order_id` (UUID FK → `orders`), `payment_type` (ENUM: `ONLINE`, `DOBIRKA`), `amount` (NUMERIC(10,2)), `status` (ENUM: `PRIJATA`, `NESOULAD`, `REFUNDOVANA`), `external_id` (VARCHAR(128) UNIQUE — `NFR-04` idempotency), `received_at` (TIMESTAMPTZ). |
| **CodVerification** (`OvereniCOD`) | `cod_verifications` | `id` (UUID PK), `order_id` (UUID UNIQUE FK → `orders`), `token_hash` (CHAR(64) UNIQUE — **store SHA-256 hash only!**), `sent_at` (TIMESTAMPTZ), `expires_at` (TIMESTAMPTZ = `sent_at + TM-02`), `status` (ENUM: `CEKA`, `POTVRZENO`, `VYPRSELO`), `confirmed_at` (TIMESTAMPTZ nullable). |
| **RiskAssessment** (`HodnoceniRizika`) | `risk_assessments` | `id` (UUID PK), `order_id` (UUID UNIQUE FK → `orders`), `score` (INT, `CHECK (score BETWEEN 0 AND 100)`), `routing_path` (ENUM: `STP`, `SMS`, `VYJIMKA`), `applied_rules` (JSONB: `[{"code": "R1", "description": "...", "points": 20}]` — `FR-11`), `rules_version` (INT), `created_at` (TIMESTAMPTZ). |
| **RiskRule** (`PravidloRizika`) | `risk_rules` | `code` (VARCHAR(8) PK: `R1`, `R2a`, `R2b`, `R3`, `R4`, `R5`, `R6`, `R7`), `description` (TEXT), `points` (INT `0..100`), `parameter` (JSONB nullable — e.g. amount thresholds `2500`/`5000`, disposable email domains), `is_active` (BOOL). |
| **OrderException** (`Vyjimka`) | `order_exceptions` | `id` (UUID PK), `order_id` (UUID FK → `orders`), `exception_type` (ENUM: `RIZIKO`, `PLATBA_NESOULAD`, `CHYBI_ZBOZI`, `INTEGRACE`), `status` (ENUM: `OTEVRENA`, `V_RESENI`, `SCHVALENA`, `ZAMITNUTA`), `assignee_id` (UUID nullable FK → `users`), `rejection_reason` (TEXT nullable — mandatory when `ZAMITNUTA`), `contacts` (JSONB list `{channel, outcome, note, timestamp, author}`), `sla_due_at` (TIMESTAMPTZ), `sla_breached_notified` (BOOL default false), `version` (INT default 1 — optimistic claim lock), `created_at`, `resolved_at` (TIMESTAMPTZ nullable). Index: `(status, created_at)`. |
| **Shipment** (`Zasilka`) | `shipments` | `id` (UUID PK), `order_id` (UUID UNIQUE FK → `orders`), `carrier_code` (ENUM), `tracking_number` (VARCHAR(64) UNIQUE nullable), `label_data` (BYTEA/TEXT nullable — PDF/ZPL), `label_format` (VARCHAR(8) nullable), `label_printed` (BOOL default false — enforces single tracking email `FR-27`), `packaging_type` (ENUM nullable: `ENVELOPE`, `BOX_S`, `BOX_M`, `BOX_L`), `weight_g` (INT nullable), `cod_amount` (NUMERIC(10,2) nullable), `status` (ENUM: `OBJEDNANA`, `ZABALENA`, `PRIPRAVENA`, `PREDANA`, `DORUCENA`, `VRACENA`), `handover_protocol_id` (UUID nullable), `handed_over_at`, `delivered_at` (TIMESTAMPTZ nullable). |
| **Invoice** (`Faktura`) | `invoices` | `id` (UUID PK), `order_id` (UUID UNIQUE FK → `orders`), `invoice_number` (VARCHAR(16) UNIQUE, gapless format `FVYYYYNNNNN` with no spaces), `issue_date` (DATE), `tax_date` (DATE), `total_amount` (NUMERIC(10,2)), `pdf_bytes` (BYTEA), `isdoc_xml` (TEXT), `exported_to_accounting` (BOOL default false). |
| **Notification** (`Notifikace`) | `notifications` | `id` (UUID PK), `order_id` (UUID FK → `orders`), `channel` (ENUM: `EMAIL`, `SMS`), `template_code` (VARCHAR(64)), `recipient` (VARCHAR(254)), `status` (ENUM: `ODESLANO`, `CHYBA`), `error_detail` (TEXT nullable), `sent_at` (TIMESTAMPTZ). |
| **User** (`Uzivatel`) | `users` | `id` (UUID PK), `full_name` (VARCHAR(150)), `email` (VARCHAR(254) UNIQUE), `password_hash` (TEXT — Argon2id), `role` (ENUM: `ORDER_MANAGER`, `SKLADNIK`, `ADMIN`), `is_active` (BOOL default true), `created_at` (TIMESTAMPTZ). |
| **AuditLog** (`AuditZaznam`) | `audit_logs` | `id` (UUID PK), `occurred_at` (TIMESTAMPTZ default `now()`), `actor_user_id` (UUID nullable FK → `users`), `actor_type` (VARCHAR(16): `USER` or `SYSTEM`), `entity_name` (VARCHAR(64)), `entity_id` (VARCHAR(64)), `action` (VARCHAR(64)), `old_value` (JSONB nullable), `new_value` (JSONB nullable), `correlation_id` (VARCHAR(64) nullable). **Protected by PostgreSQL trigger blocking `UPDATE` and `DELETE` (`NFR-10`)!** |

#### Supporting System Tables (Zero-Redis Operation & Dynamic Configuration)
1. **`system_settings`**: `key` (PK), `value` (JSONB), `rules_version` (INT), `updated_at` — stores routing thresholds (`threshold_sms = 40`, `threshold_exception = 70`), timer durations (`tm01_minutes = 30`, `tm02_minutes = 120`, `tm03_work_hours = 4`), working hours schedule, and email/phone blacklists (`NFR-12`).
2. **`scheduled_jobs`** (Transactional Outbox & Durable Timers): `id` (UUID PK), `job_type` (`TM01_PAYMENT_TIMEOUT`, `TM02_COD_TIMEOUT`, `TM03_SLA_CHECK`, `BOOK_CARRIER`, `SEND_NOTIFICATION`, `PRINT_LABEL`, `REFUND_PAYMENT`, `EXPORT_INVOICE`, `GDPR_ANONYMIZE`), `order_id` (UUID nullable), `dedup_key` (VARCHAR(128) UNIQUE nullable), `payload` (JSONB), `status` (`PENDING`, `PROCESSING`, `DONE`, `CANCELLED`, `FAILED`), `attempts` (INT default 0), `max_attempts` (INT default 3), `run_at` (TIMESTAMPTZ), `last_error` (TEXT nullable), `created_at`, `updated_at`. Partial index: `(status, run_at) WHERE status = 'PENDING'`.
3. **`yearly_sequences`**: `(sequence_name, year)` PK, `last_value` (INT) — atomic gapless sequence generation for `YYYY-NNNNNN` and `FVYYYYNNNNN` via `INSERT ... ON CONFLICT DO UPDATE RETURNING last_value`.
4. **`processed_webhooks`**: `(webhook_source, external_event_id)` PK, `received_at` — guarantees strict idempotency for `IF-02` and `IF-06` (`NFR-04`).

### 5.2 Explicit 15-State Order State Machine

`OrderStateMachine` must raise `InvalidOrderStateTransitionError` on any transition outside this graph and atomically append an `AuditLog` entry inside the same transaction for every valid transition:

```mermaid
stateDiagram-v2
    [*] --> NOVA: E01 (IF-01 Order Intake)
    NOVA --> REZERVOVANA: T01 (All items reserved)
    NOVA --> ZRUSENA: T02 (NEDOSTUPNOST)
    REZERVOVANA --> CEKA_NA_PLATBU: G02 (ONLINE)
    REZERVOVANA --> HODNOCENA: G02 (DOBIRKA -> T04)
    CEKA_NA_PLATBU --> HODNOCENA: E02 (Valid payment -> T04)
    CEKA_NA_PLATBU --> VYJIMKA: E02 (PLATBA_NESOULAD)
    CEKA_NA_PLATBU --> ZRUSENA: E03/T03 (30m NEZAPLACENO)
    HODNOCENA --> SCHVALENA_K_PRIPRAVE: G03 (STP)
    HODNOCENA --> CEKA_NA_OVERENI_COD: G03 (COD & score 40-69)
    HODNOCENA --> VYJIMKA: G03 (score >= 70)
    CEKA_NA_OVERENI_COD --> SCHVALENA_K_PRIPRAVE: E04 (Token confirmed)
    CEKA_NA_OVERENI_COD --> ZRUSENA: E05/T06 (2h NEPOTVRZENA_DOBIRKA)
    VYJIMKA --> SCHVALENA_K_PRIPRAVE: G04 (OM Approved)
    VYJIMKA --> ZRUSENA: T08 (ZAMITNUTO_OM)
    VYJIMKA --> V_PRIPRAVE: OM resolved CHYBI_ZBOZI/INTEGRACE
    SCHVALENA_K_PRIPRAVE --> V_PRIPRAVE: G05 split (FR-21)
    V_PRIPRAVE --> VYJIMKA: FR-37 (CHYBI_ZBOZI)
    V_PRIPRAVE --> VYCHYSTANO: T10 (All EANs scanned)
    VYCHYSTANO --> PRIPRAVENA: T11 + G05 join + T12
    PRIPRAVENA --> PREDANA_DOPRAVCI: T13 (Handover scan)
    PREDANA_DOPRAVCI --> DORUCENA: E06/T14 (DELIVERED + invoice)
    PREDANA_DOPRAVCI --> VRACENA: E07 (RETURNED / manual UC-05 2a)
    VRACENA --> NEDORUCENA: T15 (Return inspected)
```

> **Note on `INTEGRACE` Exception During Preparation (`AC-22.2`):** When the carrier API fails 3 times (`NFR-05`), create `OrderException(exception_type=INTEGRACE)` in the Order Manager queue while keeping `Order.status = V_PRIPRAVE` so warehouse picking/packing is not blocked; once resolved, the label is retrieved and `G05` join completes automatically.

---

## 6. Domain Logic, Risk Engine (`R1–R7`), Timers & External Interfaces

### 6.1 Risk Scoring Rules (`T04`, `FR-08` through `FR-11`)
All rule points, parameters, and thresholds are editable by `ADMIN` at runtime without redeployment (incrementing `rules_version` on change):
- **`R1`** (`+20 pts`): New customer (`completed_orders_count == 0`).
- **`R2a`** (`+15 pts`): Order value `2,500.00 <= total_amount <= 5,000.00` CZK.
- **`R2b`** (`+30 pts`): Order value `total_amount > 5,000.00` CZK (**mutually exclusive with `R2a` — replaces `R2a`!**).
- **`R3`** (`+10 pts`): Payment method is `DOBIRKA` (COD).
- **`R4`** (`+35 pts per return`): Multiplied by unclaimed COD count in the last 12 months (`35 * unclaimed_cod_12m_count`).
- **`R5`** (`+10 pts`): Billing and shipping addresses differ (normalized comparison of street, city, postal code, country).
- **`R6`** (`+25 pts`): Customer email domain matches the configurable disposable-domain list (e.g., `tempmail.com`, `mailinator.com`, `10minutemail.com`, `guerrillamail.com`).
- **`R7`** (`score = 100`): Customer email or phone is on the blacklist (`is_blacklisted == true` or blacklist entry match).
- **Final Score:** `min(100, sum_of_active_matched_rules)`. Any unexpected evaluation exception must fail safe by routing to `VYJIMKA`.
- **Triage Routing (`G03`, `FR-09`):**
  1. `score >= threshold_exception` (default `70`) → path `VYJIMKA`, status `VYJIMKA`, create `OrderException(RIZIKO)`.
  2. Else if `payment_method == DOBIRKA` **AND** `score >= threshold_sms` (default `40`) → path `SMS`, status `CEKA_NA_OVERENI_COD`, trigger `T05` (`FR-12`).
  3. Else → path `STP`, status `SCHVALENA_K_PRIPRAVE` → immediately trigger `FR-21` (`V_PRIPRAVE`).

### 6.2 Durable Timers (`TM-01`, `TM-02`, `TM-03`)
- **`TM-01` (30 min — `FR-04`, `FR-06`):** Scheduled upon entering `CEKA_NA_PLATBU`. On expiration, lock order row; if still `CEKA_NA_PLATBU`, release reservations (`UVOLNENA`, `reserved -= qty`), transition to `ZRUSENA` (`NEZAPLACENO`), and enqueue cancellation email.
- **`TM-02` (2 h — `FR-12`, `FR-14`):** Scheduled upon entering `CEKA_NA_OVERENI_COD`. On expiration, lock order row; if still waiting, release reservations, set `CodVerification.status = VYPRSELO`, transition order to `ZRUSENA` (`NEPOTVRZENA_DOBIRKA`), and enqueue cancellation email.
- **`TM-03` (4 working hours — `FR-20`):** Computed against the configurable working-hours calendar (default Mon–Fri `08:00–17:00` `Europe/Prague`). Unresolved exceptions past `sla_due_at` are highlighted red in the OM queue and trigger an alert email to the e-shop manager (`ADMIN`).

### 6.3 External Interfaces (`IF-01` through `IF-08`)

| ID | Direction & Endpoint / Port | Security, Behavior & Error Handling |
| :--- | :--- | :--- |
| **IF-01** | `POST /api/orders` (E-shop → OrderHub) | Header `X-API-Key` verified via `hmac.compare_digest`. Strict validation (`422` naming invalid/missing field per `AC-01.2`). Idempotent on `eshopOrderId`. Synchronously executes `FR-01` + `FR-02`/`FR-03` + `FR-04` (and `FR-08`/`FR-09` for COD) in `< 1 s` (`NFR-01`). |
| **IF-02** | `POST /api/webhooks/payment` + `PaymentGatewayPort.refund()` | Headers `X-Signature` (`HMAC-SHA256` over `raw_body`) & `X-Timestamp`. Invalid signature → `401`. Duplicate `externalId` → `200 OK` no-op (`NFR-04`). Amount mismatch → `Payment(NESOULAD)` + `OrderException(PLATBA_NESOULAD)`. Payment on already `ZRUSENA` order → enqueue `REFUND_PAYMENT` (`FR-07`). |
| **IF-03** | `NotificationPort` (OrderHub → Email/SMS Gateway) | Czech templates (`CANCEL_OUT_OF_STOCK`, `CANCEL_UNPAID`, `COD_VERIFICATION`, `CANCEL_COD_EXPIRED`, `CANCEL_REJECTED_OM`, `SHIPMENT_TRACKING`, `ORDER_DELIVERED_INVOICE`, `SLA_BREACH_ALERT`). Every send attempt is logged in `notifications` (`ODESLANO` / `CHYBA`). Retry `10 s, 60 s, 5 min`. |
| **IF-04** | `GET /api/cod/confirm/{token}` (preview) & `POST /api/cod/confirm/{token}` (confirm) + React `/cod/confirm/:token` | Public, rate-limited. `GET` only checks token validity without consuming it (prevents SMS/email link-preview scanners from burning single-use tokens!); clicking "Potvrdit" sends `POST` to atomically consume the token once (`FR-13`, `AC-13.1`, `AC-13.2`). |
| **IF-05** | `CarrierPort.book_shipment()` (OrderHub → Carrier API) | Async outbox job after `G05` split. Sends address, sum of item weights, COD amount; stores `tracking_number` and `label_data` (PDF/ZPL). HTTP `5xx`/network error → retry `10 s, 60 s, 5 min` → `OrderException(INTEGRACE)`. HTTP `4xx` → immediate `OrderException(INTEGRACE)`. |
| **IF-06** | `POST /api/webhooks/carrier` (Carrier → OrderHub) | `HMAC-SHA256` signature (`401` on invalid), idempotent on `externalEventId` (`200 OK` on duplicate). `DELIVERED` → `T14` (`on_hand -= qty`, `reserved -= qty`, `Reservation=SPLNENA`, record COD payment, generate `FVYYYYNNNNN` PDF/ISDOC invoice, email invoice, set `DORUCENA`). `RETURNED` → set `VRACENA` (warehouse returns queue). |
| **IF-07** | `PrinterPort.print_label()` (OrderHub → Packing Station Printer) | Automatically triggered within `< 10 s` once **both** `G05` join conditions hold (`Shipment.status == ZABALENA` **AND** `Shipment.label_data IS NOT NULL`). On first print (`label_printed == false`), sends tracking email once, sets `label_printed = true`, and transitions order to `PRIPRAVENA`. Reprints never resend the tracking email (`FR-27`). |
| **IF-08** | `AccountingPort.export_invoice()` (OrderHub → Accounting) | Exports issued invoice (REST JSON + ISDOC XML) with `10 s, 60 s, 5 min` retries. |

---

## 7. Role-Based UX/UI Specification (React + Tailwind CSS + Custom CSS)

### 7.1 Warehouse Terminal (`role = SKLADNIK` — `NFR-09`, `UC-02` through `UC-05`)
- **Zero-Mouse Ergonomics (`NFR-09`):** Every warehouse screen must operate 100% via USB/Bluetooth HID barcode scanner and keyboard shortcuts (`Enter`, `Esc`, `F2` Next Order, `F4` Reprint Label, `F8` Missing Item). Minimum base font size on warehouse screens is **`16px`** (`24–32px` for shelf locations, SKUs, EANs, and quantities), high contrast, scan feedback latency **< 500 ms**.
- **Global HID Barcode Scanner Listener & Web Audio Synthesizer:**
  - Implement a keystroke-cadence listener in the Model/Presenter layer detecting rapid HID scanner bursts (`< 30 ms` inter-key interval ending with `Enter`) without requiring focus inside an `<input>`, paired with an accessible manual EAN keyboard input fallback.
  - Synthesize audio feedback via **Web Audio API** (`AudioContext`, zero external audio files): valid scan = crisp high beep (880 Hz, 90 ms) + green CSS pulse; wrong EAN or quantity exceeded (`FR-24`) = distinct double low buzz (220 Hz, 2× 180 ms) + red CSS flash + clear Czech error banner.
- **Warehouse Screens:**
  1. **Picking (`UC-02`):** "Next Order" loads the oldest `V_PRIPRAVE` order and displays items **sorted ascending by `location` (`A-01` before `C-02` — `AC-23.1`)**. "Complete Picking" unlocks only when `scanned_quantity == quantity` for all rows. Includes "Missing Item" action (`FR-37`).
  2. **Packing (`UC-03`):** Scan order number → select packaging type + enter parcel weight in grams. If `abs(entered - expected_items_weight) / expected_items_weight > 0.20`, Presenter requires explicit confirmation of the deviation warning (`AC-25.1`). Clearly shows parallel label state ("Label Printed", "Waiting for Carrier Label — move to holding zone", or "Print Failed — Reprint").
  3. **Carrier Handover (`UC-04`):** Select carrier → view `PRIPRAVENA` parcels → scan parcel labels during loading (reject wrong carrier `AC-28.2`, warn on unscanned parcels) → confirm handover to transition scanned orders to `PREDANA_DOPRAVCI` and generate a printable **PDF Handover Protocol** (`FR-28`).
  4. **Returns Processing (`UC-05`):** Queue of `VRACENA` orders + label scan (supporting `UC-05 alt 2a` manual intake if parcel arrives before webhook) → mark each item `Undamaged` (`Nepoškozeno` → back to free stock) or `Damaged` (`Poškozeno` → written off from `on_hand` with audit entry) → increments customer `unclaimed_cod_12m_count` for COD orders and closes order as `NEDORUCENA`.

### 7.2 Order Manager Workspace (`role = ORDER_MANAGER` — `UC-01`, `FR-15..20`, `FR-35`, `FR-36`)
1. **Exception Queue (`FR-15`, `FR-20`):** Sorted oldest-first (`created_at ASC` — `AC-15.1`). Displays order number, total CZK, risk score, exception type (`RIZIKO`, `PLATBA_NESOULAD`, `CHYBI_ZBOZI`, `INTEGRACE`), age, and SLA badge (red highlight past 4 working hours `AC-20.1`). Clicking "Claim" atomically locks the exception (`V_RESENI`) for that OM; other OMs view it read-only with the assignee's name.
2. **Exception Detail (`FR-16..19`):** Order items, shipping vs. billing address diff highlight, payment info, **explainable risk score breakdown listing each matched rule and points (`FR-11`, `AC-11.1`)**, customer history (`Completed Orders`, `Unclaimed CODs in last 12m` — `AC-16.1`), customer contact log form (phone/email, outcome, note — `FR-17`), and actions: "Return to Queue", "Approve" (`FR-18`), or "Reject" with mandatory reason (`FR-19`, `AC-19.1`).
3. **Orders Overview (`FR-35`) & KPI Dashboard (`FR-36`):** Filter orders by status, date range, and payment method + search by order number; KPI cards showing `STP / SMS / VYJIMKA` percentage split and average Order Lead Time over a selected period.

### 7.3 Administration (`role = ADMIN` — `FR-10`, `FR-34`, `NFR-12`)
- Live configuration editor for `R1–R7` rule points/active flags, disposable email domains (`R6`), blacklist (`R7`), routing thresholds (`40` / `70`), and timers (`TM-01`, `TM-02`, `TM-03`). Every change takes effect immediately for newly evaluated orders and logs old/new JSON values to `audit_logs` (`AC-10.1`).
- Immutable Audit Log viewer with filtering by entity/order (`FR-34`, `NFR-10` — zero edit or delete controls).

### 7.4 Public COD Confirmation Page (`/cod/confirm/:token` — `FR-13`)
- Fast, unauthenticated Czech customer page: fetches summary via `GET`, shows order number and COD amount, and upon clicking "Potvrdit objednávku" submits `POST` → renders "Děkujeme, vaše objednávka byla potvrzena". Used or expired tokens render "Odkaz již neplatí" without mutating order state (`AC-13.2`).

---

## 8. Security Architecture (Security-by-Design)

1. **Authentication & Session Security (`NFR-07`):**
   - Hash passwords exclusively with **Argon2id** (`pwdlib[argon2]`).
   - Issue signed JWT/session tokens inside `HttpOnly; SameSite=Lax; Secure` cookies (`COOKIE_SECURE=false` allowed only in local HTTP `dev`/`test` via `.env`, `true` in production) paired with `X-CSRF-Token` validation on all state-changing cookie-authenticated requests.
2. **Strict Role-Based Access Control (`NFR-07`):**
   - Enforce `require_roles(...)` FastAPI dependencies on every internal endpoint.
   - `SKLADNIK` is restricted strictly to `/api/warehouse/*` and `/api/auth/me`; accessing `/api/exceptions/*`, `/api/orders`, or `/api/admin/*` **must return `403 Forbidden`** (verified by automated integration test).
3. **Cryptographic Verification of External Interfaces:**
   - `IF-01`: Constant-time API key comparison (`hmac.compare_digest`).
   - `IF-02` & `IF-06`: `HMAC-SHA256` computed over the **exact raw request body bytes (`await request.body()`)** + `X-Timestamp` replay window check (reject timestamps older than 300 seconds). Missing/invalid signature or stale timestamp → `401 Unauthorized` (`AC-29.2`).
   - `IF-04`: Generate tokens with `secrets.token_urlsafe(32)` (256-bit entropy). Store **only `hashlib.sha256(token.encode()).hexdigest()`** in `cod_verifications.token_hash`. Consume atomically via `UPDATE cod_verifications SET status='POTVRZENO', confirmed_at=now() WHERE token_hash=:h AND status='CEKA' AND expires_at > now() RETURNING order_id`.
4. **Input Hardening, Rate Limiting & Headers:**
   - Parameterized SQLAlchemy ORM queries only, strict Pydantic v2 models (`extra="forbid"`).
   - Sliding-window rate limiter on `/api/auth/login` (10 req/min/IP) and `/api/cod/confirm/*` (20 req/min/IP).
   - Security headers middleware: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Strict-Transport-Security` in production.
5. **Immutable Audit (`NFR-10`) & GDPR Anonymization (`NFR-08`):**
   - Enforce a PostgreSQL `BEFORE UPDATE OR DELETE` trigger on `audit_logs` raising an exception on any mutation attempt (24-month retention).
   - Redact PII, passwords, API keys, and raw COD tokens from `structlog` output.
   - Implement `anonymize_inactive_customers(cutoff_months=36)`: anonymize personal fields (`first_name`, `last_name`, `email`, `phone`) for customers whose last order is older than 36 months and have no open orders, while preserving statutory tax fields on issued `invoices` (`NFR-08`).

---

## 9. Scaling, Concurrency & Reliability (Zero-Docker, Zero-Redis)

1. **Atomic Multi-Item Stock Reservation Under Flash-Drop Concurrency (`NFR-01`, `NFR-02`, `FR-02`, `FR-03`):**
   - Sort requested order items ascending by `product_id` before locking to **guarantee zero deadlocks** under concurrent overlapping carts.
   - Within a single DB transaction, lock target rows via `SELECT ... FROM stock_items WHERE product_id IN (...) ORDER BY product_id ASC FOR UPDATE` and check `on_hand - reserved >= requested_qty` across **all** items:
     - If all items are available → increment `reserved += qty` and `version += 1`, insert `reservations(AKTIVNI)`, and transition order to `REZERVOVANA`.
     - If any item lacks sufficient free stock → **modify zero stock rows**, transition order immediately to `ZRUSENA` (`NEDOSTUPNOST`), and insert an outbox job to send the apology email listing every unavailable item (`AC-03.1`).
2. **Race-Free Parallel Gateway Join `G05` (`FR-26`, `FR-27`):**
   - Branch A (`T09` carrier booking) and Branch B (`T10` picking → `T11` packing) run concurrently.
   - Upon completion of either `T09` or `T11`, acquire `SELECT ... FROM shipments WHERE order_id = :id FOR UPDATE` and check `status == 'ZABALENA' AND label_data IS NOT NULL AND label_printed == FALSE`.
   - Whichever branch finishes second atomically schedules the label print job (`IF-07`) and single tracking email (`T12`), preventing both lost prints and duplicate tracking emails regardless of branch completion order (`AC-26.1`, `AC-26.2`).
3. **PostgreSQL `SKIP LOCKED` Transactional Outbox & Durable Scheduler (`NFR-05`, `NFR-06`):**
   - Persist every asynchronous side effect and timer (`TM-01`, `TM-02`, `TM-03`) into `scheduled_jobs` **in the exact same PostgreSQL transaction** as the domain state transition.
   - Cancel active timers atomically via `UPDATE scheduled_jobs SET status='CANCELLED' WHERE dedup_key=:key AND status='PENDING'`.
   - The worker (`app/worker.py`) polls every `2 s` (and exposes a deterministic `await worker.run_due_jobs(now=...)` entrypoint for instant integration testing) using:
     ```sql
     SELECT * FROM scheduled_jobs
     WHERE status = 'PENDING' AND run_at <= :now
     ORDER BY run_at ASC
     LIMIT 20
     FOR UPDATE SKIP LOCKED;
     ```
   - Multiple stateless API and worker processes can scale horizontally across CPU cores/hosts without duplicate execution, and all timers survive process crashes/restarts with `< 60 s` precision (`NFR-06`).
   - Failed external calls (`IF-03`, `IF-05`, `IF-07`, `IF-08`) reschedule `run_at` with exact delays **`+10 s` (retry 1), `+60 s` (retry 2), `+300 s` (retry 3)**. After the 3rd failure, mark the job `FAILED`, create `OrderException(INTEGRACE)`, and emit a monitoring alert (`NFR-05`, `NFR-13`).
4. **Horizontal Stateless Readiness:**
   - Keep zero mutable workflow state in Python process memory; tune `asyncpg` pooling (`pool_size=20, max_overflow=20`) and paginate list endpoints.

---

## 10. MoSCoW Prioritization Matrix

| Priority | Functional Requirements (`FR`) | Non-Functional Requirements (`NFR`) | Implementation Rule |
| :--- | :--- | :--- | :--- |
| **M — Must Have** (Core MVP Process) | `FR-01`..`FR-06`, `FR-08`, `FR-09`, `FR-11`..`FR-16`, `FR-18`, `FR-19`, `FR-21`..`FR-32`, `FR-34` | `NFR-01`, `NFR-02`, `NFR-04`..`NFR-10` | **Phases 1–5:** Mandatory core; 100% of `M` requirements must pass before moving to Phase 6. |
| **S — Should Have** (Operational Completeness) | `FR-07` (late payment auto-refund), `FR-10` (Admin live rule config), `FR-17` (OM customer contact log), `FR-33` (notification templates & log), `FR-35` (orders list & filters), `FR-37` (missing shelf stock exception) | `NFR-03`, `NFR-11` (Czech locale & CZK), `NFR-12` (zero-redeploy config), `NFR-13` (5-min failure alert) | **Phase 6:** Implement immediately after core stabilization (apply `NFR-11` Czech UI labels/formatting from Phase 1). |
| **C — Could Have** (Management Insights) | `FR-20` (4-working-hour exception SLA highlight & manager alert), `FR-36` (KPI dashboard: `STP/SMS/VYJIMKA` & Lead Time) | — | **Phase 7:** Implement after all `M` and `S` acceptance gates pass. |
| **W — Won't Have** (Excluded from v1) | `FR-38` (Customer self-service order cancellation portal) | — | **DO NOT IMPLEMENT!** Do not expose any public customer cancellation endpoint. |

---

## 11. Step-by-Step Build Roadmap & Verification Gates

Execute phases strictly in order. At the end of every phase, run its **Verification Gate** and fix any failures before proceeding.

### Phase 0: Monorepo Scaffolding, Local PostgreSQL Setup & Quality Tooling
- **Tasks:**
  1. Initialize `backend/` (`pyproject.toml`, FastAPI, SQLAlchemy 2.0, Alembic, pytest, ruff, mypy) and `frontend/` (Vite, React 19, strict TypeScript, Tailwind CSS, Vitest, Playwright).
  2. Create local PostgreSQL databases `orderhub_dev` and `orderhub_test` via local `createdb`/`psql` (no Docker) and configure `.env.example` + `.env`.
  3. Set up custom CSS layers (`tokens.css`, `scanner.css`, `print.css`), RFC 7807 error middleware, and `/api/health/live` + `/api/health/ready` (`SELECT 1` DB check).
- **Phase 0 Verification Gate:**
  - `uv run ruff check . && uv run mypy app && uv run pytest`
  - `npm run typecheck && npm run lint && npm run test -- --run`

### Phase 1 (MUST): Database Schema (16 Entities), State Machine, Sequences & Immutable Audit
- **Tasks:**
  1. Implement all 16 SQLAlchemy ORM models + `system_settings`, `scheduled_jobs`, `yearly_sequences`, `processed_webhooks`.
  2. Generate and apply Alembic migration including `stock_items` `CHECK` constraints and the PostgreSQL `audit_logs` immutability trigger (`NFR-10`).
  3. Implement `OrderStateMachine` (15 states), atomic yearly sequence generator (`YYYY-NNNNNN`, `FVYYYYNNNNN`), and `seed_dev_data.py` (merch S–XXL SKUs with valid EAN-13 codes and shelf locations, rules `R1–R7`, users for `ADMIN`, `ORDER_MANAGER`, `SKLADNIK`).
- **Phase 1 Verification Gate:**
  - Automated tests verifying all valid/invalid transitions across the 15 states, PostgreSQL rejection of `UPDATE`/`DELETE` on `audit_logs` (`NFR-10`), concurrent sequence uniqueness, and `AC-34.1`.

### Phase 2 (MUST): Order Intake (`IF-01`) & Atomic Stock Reservation (`T01`, `T02`)
- **Tasks:**
  1. Implement `POST /api/orders` with `X-API-Key` (`hmac.compare_digest`), strict Pydantic validation (`422` naming invalid field), and `eshopOrderId` idempotency (`FR-01`).
  2. Implement deadlock-free `SELECT ... FOR UPDATE` multi-item stock reservation (`FR-02`) and all-or-nothing stock-out cancellation (`NEDOSTUPNOST`) + outbox apology email (`FR-03`).
  3. Implement payment branching: `ONLINE` (`CEKA_NA_PLATBU` + schedule `TM-01` +30 min) vs. `DOBIRKA` (`FR-04`).
- **Phase 2 Verification Gate:**
  - Tests passing for `AC-01.1`, `AC-01.2`, `AC-02.1`, `AC-02.2`, `AC-03.1`, `AC-04.1` + **50-concurrent-orders stress test competing for limited stock (`NFR-02` — free stock never drops below `0`)**.

### Phase 3 (MUST): Payments (`IF-02`), Risk Engine (`R1–R7`), COD Token (`IF-04`) & Durable Timers
- **Tasks:**
  1. Implement `POST /api/webhooks/payment` with raw-body `HMAC-SHA256`, idempotency (`NFR-04`), `TM-01` cancellation, amount mismatch exception (`PLATBA_NESOULAD` — `FR-05`), and `TM-01` timeout handler (`FR-06`).
  2. Implement `RiskScoringEngine` (`R1–R7`), persisted `RiskAssessment` with rule breakdown (`FR-08`, `FR-11`), and `STP / SMS / VYJIMKA` routing (`FR-09`).
  3. Implement single-use COD token generation (`SHA-256` hash in DB), SMS + email dispatch (`FR-12`), public `GET/POST /api/cod/confirm/{token}` endpoints (`FR-13`), and `TM-02` 2-hour timeout (`FR-14`).
  4. Implement `app/worker.py` (`FOR UPDATE SKIP LOCKED` + `10 s, 60 s, 5 min` retries → `INTEGRACE` per `NFR-05`).
- **Phase 3 Verification Gate:**
  - Tests passing for `AC-05.1`, `AC-05.2`, `AC-06.1`, `AC-08.1`, `AC-09.1..4`, `AC-12.1`, `AC-13.1`, `AC-13.2`, `AC-14.1`, `NFR-04`, `NFR-05`, and timer survival across worker restart (`NFR-06`).

### Phase 4 (MUST): Auth/RBAC, Frontend MVP Core & Order Manager Exception Flow (`UC-01`)
- **Tasks:**
  1. Implement Argon2id login, `HttpOnly` cookie + `X-CSRF-Token`, and RBAC guards across all endpoints (`NFR-07`).
  2. Build Frontend MVP foundation (`BasePresenter`, `usePresenter`, CSRF-aware API client, login screen, role shell, and public `/cod/confirm/:token` View/Presenter).
  3. Build backend + Frontend MVP (`ExceptionQueuePresenter`, `ExceptionDetailPresenter` + passive Views) for `UC-01`: oldest-first queue (`FR-15`), optimistic-locked claiming (`V_RESENI`), detail with score breakdown (`FR-11`) & customer history (`FR-16`), approval (`FR-18`), and rejection with mandatory reason + refund (`FR-19`).
- **Phase 4 Verification Gate:**
  - Backend integration tests: `NFR-07` (`SKLADNIK` receives `403` on `/api/exceptions`), `AC-11.1`, `AC-15.1`, `AC-16.1`, `AC-18.1`, `AC-19.1`, `AC-19.2`.
  - Frontend `Vitest` unit tests for Presenters (login, queue ordering, empty rejection reason block, COD token confirmation).

### Phase 5 (MUST): Parallel Preparation (`G05`), Warehouse Terminal (`UC-02..05`), Carrier & Invoicing
- **Tasks:**
  1. Implement `G05` split (`FR-21`): entering `V_PRIPRAVE` simultaneously queues warehouse picking and schedules `BOOK_CARRIER` (`FR-22`, `IF-05`).
  2. Build warehouse endpoints and Frontend MVP terminal (`PickingPresenter`, `PackingPresenter`, `HandoverPresenter`, `ReturnIntakePresenter` + HID scanner + Web Audio + `>= 16px` zero-mouse UX per `NFR-09`):
     - `UC-02`: Location-sorted picking & EAN-13 scan validation (`FR-23`, `FR-24`).
     - `UC-03`: Packing with ±20% weight warning (`FR-25`), race-free `G05` join (`FR-26`), auto-print `IF-07` & single tracking email (`FR-27`).
     - `UC-04`: Carrier handover scanning + PDF handover protocol (`FR-28`).
     - `UC-05`: Return inspection (undamaged/damaged) & customer COD score update (`FR-31`, `FR-32`).
  3. Implement `POST /api/webhooks/carrier` (`IF-06` with `HMAC-SHA256`): `DELIVERED` → stock deduction, `FVYYYYNNNNN` PDF + ISDOC invoice generation, `IF-08` export, invoice email, `DORUCENA` (`FR-29`, `FR-30`); `RETURNED` → `VRACENA` (`FR-31`).
- **Phase 5 Verification Gate:**
  - Tests passing for `AC-21.1` through `AC-32.2` (including concurrent `T09` + `T11` completion race test on `G05` join) + `Vitest` unit tests for all 4 warehouse Presenters.

### Phase 6 (SHOULD): Operational Completeness & Live Administration
- **Tasks:**
  1. Late payment auto-refund on canceled orders (`FR-07`, `AC-07.1`).
  2. Admin UI + API for runtime editing of `R1–R7` rules, thresholds, and timers without redeployment, with audit logging (`FR-10`, `NFR-12`, `AC-10.1`).
  3. Customer contact logging in exception detail (`FR-17`, `AC-17.1`).
  4. Full Czech notification templates and `notifications` delivery log (`FR-33`, `NFR-11`, `AC-33.1`).
  5. Orders list with status/date/payment filters and order-number search (`FR-35`, `AC-35.1`).
  6. Warehouse "Missing Item on Shelf" reporting → `OrderException(CHYBI_ZBOZI)` (`FR-37`, `AC-37.1`).
  7. Internal failure monitoring & 5-minute administrator alerting (`NFR-13`).
- **Phase 6 Verification Gate:**
  - Tests passing for `AC-07.1`, `AC-10.1`, `AC-17.1`, `AC-33.1`, `AC-35.1`, `AC-37.1`, `NFR-12`, `NFR-13`.

### Phase 7 (COULD + Hardening): Exception SLA, KPI Dashboard, GDPR, Load & Full E2E Audit
- **Tasks:**
  1. 4-working-hour exception SLA tracking (`TM-03`), red queue highlighting, and manager email alert (`FR-20`, `AC-20.1`).
  2. KPI Dashboard (`STP / SMS / VYJIMKA` share and average Order Lead Time — `FR-36`, `AC-36.1`).
  3. Scheduled 36-month GDPR customer anonymization job preserving accounting invoices (`NFR-08`).
  4. Throughput benchmark (`100 orders/min`: intake `p95 < 1 s`, risk evaluation `p95 < 2 s` — `NFR-01`) and Playwright E2E suite covering `UC-01` through `UC-05`.
- **Phase 7 Verification Gate (Final Release Gate):**
  - Every checkbox in Section 12 checked and backed by a passing automated test; `ruff`, `mypy --strict`, `tsc --noEmit`, `eslint`, `pytest`, `vitest`, and `playwright` pass with zero errors.

---

## 12. Complete Acceptance Criteria Verification Checklist (Definition of Done)

Every item below must be verified by an automated test in the repository:

### Functional Acceptance Criteria (`AC-01.1` through `AC-37.1`)
- [x] **AC-01.1**: Valid 2-item order (`POST /api/orders`) → `201` with `orderId`, initial `NOVA` transition logged in audit trail.
- [x] **AC-01.2**: Order missing customer email → `422` naming the invalid field; no order created.
- [x] **AC-02.1**: Product A (`on_hand=5, reserved=0`) + order for 2 units → 2 reserved, free = 3, status `REZERVOVANA`.
- [x] **AC-02.2**: Product A (free = 5) + two simultaneous orders for 3 units each → exactly one reserved, the second canceled via `NEDOSTUPNOST`, free stock never `< 0`.
- [x] **AC-03.1**: Order containing A (available) and B (free = 0) → zero reservations created, status `ZRUSENA` / `NEDOSTUPNOST`, apology email names Product B.
- [x] **AC-04.1**: Reserved order with `ONLINE` payment → status `CEKA_NA_PLATBU`, timer `TM-01` scheduled for +30 min.
- [x] **AC-05.1**: 890 CZK order in `CEKA_NA_PLATBU` + valid signed `paid` webhook for 890 CZK → `Payment(PRIJATA)`, `TM-01` canceled, risk evaluation triggered.
- [x] **AC-05.2**: 890 CZK order + webhook for 500 CZK → `Payment(NESOULAD)`, order halted in OM queue with `PLATBA_NESOULAD` exception.
- [x] **AC-06.1**: `CEKA_NA_PLATBU` (2 units of A reserved) + 30 min elapses unpaid → reservation `UVOLNENA`, free A +2, status `ZRUSENA` / `NEZAPLACENO`, email sent.
- [x] **AC-07.1**: Order canceled (`NEZAPLACENO`) + late payment webhook arrives → refund triggered via `IF-02`, `Payment(REFUNDOVANA)`, order remains `ZRUSENA`.
- [x] **AC-08.1**: New customer, `DOBIRKA`, 3,200 CZK → score `20 + 10 + 15 = 45`, matched rules `R1, R2a, R3`.
- [x] **AC-09.1**: Score 39, `DOBIRKA` → path `STP`, status `SCHVALENA_K_PRIPRAVE` (→ `V_PRIPRAVE`).
- [x] **AC-09.2**: Score 55, `DOBIRKA` → path `SMS`, status `CEKA_NA_OVERENI_COD`.
- [x] **AC-09.3**: Score 55, `ONLINE` (paid) → path `STP`.
- [x] **AC-09.4**: Score 70, any payment method → path `VYJIMKA`, order appears in OM exception queue.
- [x] **AC-10.1**: Admin changes exception threshold from 70 to 60 → next order scoring 65 routes to `VYJIMKA`, prior assessments unchanged, audit records old and new values.
- [x] **AC-11.1**: Assessment scoring 80 (`R1 + R4 + R6`) → OM exception detail displays all 3 matched rules with points summing to 80.
- [x] **AC-12.1**: Order routed to `SMS` → `CodVerification(CEKA)` created (+2 h expiry), 1 SMS and 1 email sent with confirmation link.
- [x] **AC-13.1**: Valid unused token confirmed by customer → "Děkujeme" page, `CodVerification = POTVRZENO`, order transitions to `SCHVALENA_K_PRIPRAVE` (→ `V_PRIPRAVE`).
- [x] **AC-13.2**: Already-used or expired token opened → "Odkaz již neplatí" page, order state unchanged.
- [x] **AC-14.1**: `CEKA_NA_OVERENI_COD` + 2 h elapses unconfirmed → reservations released, `CodVerification = VYPRSELO`, status `ZRUSENA` / `NEPOTVRZENA_DOBIRKA`, email sent.
- [x] **AC-15.1**: Exceptions created at 10:00 and 10:30 → 10:00 exception appears first in OM queue.
- [x] **AC-16.1**: Customer with 3 completed orders and 1 unclaimed COD → exception detail shows exact counts `3` and `1`.
- [x] **AC-17.1**: OM logs contact "phone – customer confirmed" → saved in exception history with timestamp and OM name.
- [x] **AC-18.1**: Claimed exception (`V_RESENI`) approved by OM → exception `SCHVALENA`, order `SCHVALENA_K_PRIPRAVE` → `V_PRIPRAVE`, audit logs OM and timestamp.
- [x] **AC-19.1**: Claimed exception rejected without reason → submission blocked and Reason field highlighted.
- [x] **AC-19.2**: Paid order exception rejected with reason → reservations released, `ZRUSENA` / `ZAMITNUTO_OM`, email sent, `Payment(REFUNDOVANA)`.
- [x] **AC-20.1**: Exception opened at 09:00 (working day) still open at 13:01 → highlighted red in queue, alert email sent to manager.
- [x] **AC-21.1**: Order enters `SCHVALENA_K_PRIPRAVE` → within 5 s `Shipment` booking starts and order enters warehouse picking queue in `V_PRIPRAVE`.
- [x] **AC-22.1**: Carrier API returns `201` → `Shipment` stores `tracking_number`, `label_data`, and status `OBJEDNANA`.
- [x] **AC-22.2**: Carrier API returns `5xx` → 3 retries (`10 s, 60 s, 5 min`), then `OrderException(INTEGRACE)` created for OM while order stays `V_PRIPRAVE`.
- [x] **AC-23.1**: Order items at locations `C-02` and `A-01` → picking screen lists `A-01` first, then `C-02`, with quantities.
- [x] **AC-24.1**: Order for 2 units of A + worker scans Product B EAN → audio & visual error feedback, A count remains `0/2`.
- [x] **AC-24.2**: `2/2` units of A scanned + worker scans A a 3rd time → "quantity exceeded" error feedback, count remains `2/2`.
- [x] **AC-25.1**: Expected weight 1,000 g + worker enters 1,300 g → 30% deviation warning displayed; saves only after explicit confirmation.
- [x] **AC-26.1**: Parcel `ZABALENA` while label not yet created → once carrier API returns label, print job fires automatically within 10 s.
- [x] **AC-26.2**: Label created while parcel not yet packed → print job does not fire regardless of elapsed time.
- [x] **AC-27.1**: `G05` join satisfied → print job sent, tracking email sent exactly once, order status `PRIPRAVENA`.
- [x] **AC-28.1**: 5 `PRIPRAVENA` parcels for Carrier X scanned & confirmed → all 5 orders `PREDANA_DOPRAVCI`, PDF handover protocol lists all 5 tracking numbers.
- [x] **AC-28.2**: Parcel belonging to Carrier Y scanned during Carrier X handover → "wrong carrier" error, parcel rejected.
- [x] **AC-29.1**: `PREDANA_DOPRAVCI` order + valid signed `DELIVERED` webhook → `Shipment(DORUCENA)` with timestamp, triggers `FR-30`.
- [x] **AC-29.2**: Webhook with invalid HMAC signature → `401 Unauthorized`, zero state changes.
- [x] **AC-30.1**: Product A (`on_hand=10, reserved=2`) + delivery confirmed → A (`on_hand=8, reserved=0`), `Reservation(SPLNENA)`, invoice `FVYYYYNNNNN` generated and emailed, status `DORUCENA`.
- [x] **AC-31.1**: `PREDANA_DOPRAVCI` + `RETURNED` webhook → status `VRACENA`, order queued in warehouse returns.
- [x] **AC-32.1**: COD return of 2 units of A (`on_hand=10, reserved=2`), both marked undamaged → `on_hand=10, reserved=0` (free +2), customer `unclaimed_cod_12m_count + 1`, status `NEDORUCENA`.
- [x] **AC-32.2**: Return of 2 units of A (1 undamaged, 1 damaged) → free +1, `on_hand - 1` (write-off), damage write-off recorded in audit log.
- [x] **AC-33.1**: Any notification event → creates `Notification` record with status `ODESLANO` or `CHYBA` and timestamp.
- [x] **AC-34.1**: Order transitioning through 6 states → admin audit view lists all 6 records chronologically with actor identity.
- [x] **AC-35.1**: OM filters orders by `status = VYJIMKA` → only `VYJIMKA` orders returned.
- [x] **AC-36.1**: 100 orders (90 STP, 7 SMS, 3 exceptions) → daily KPI view displays `90% / 7% / 3%` and average Order Lead Time.
- [x] **AC-37.1**: Worker clicks "Missing Item" during picking → `OrderException(CHYBI_ZBOZI)` appears in OM queue and order leaves active picking list.

### Non-Functional Verification Criteria (`NFR-01` through `NFR-13`)
- [x] **NFR-01 (Performance):** Load test at 100 orders/min → `POST /api/orders` `p95 < 1 s`, risk evaluation `p95 < 2 s`.
- [x] **NFR-02 (Stock Consistency):** 50 concurrent orders for the same product → `on_hand - reserved >= 0` invariant never violated.
- [x] **NFR-03 (Availability & Health):** `/api/health/live` and `/api/health/ready` (DB connectivity) operational + graceful worker shutdown.
- [x] **NFR-04 (Idempotency):** Delivering identical webhook (`IF-02` / `IF-06`) or `eshopOrderId` (`IF-01`) 3 times produces zero duplicate records or state mutations.
- [x] **NFR-05 (Integration Resilience):** Mock `503` confirms 3 retries (`10 s, 60 s, 5 min`) followed by `OrderException(INTEGRACE)`.
- [x] **NFR-06 (Durable Timer Precision):** `TM-01` and `TM-02` survive process restarts and fire within 60 s of expiration.
- [x] **NFR-07 (Security):** RBAC tests across all 3 roles (`403` on unauthorized routes), Argon2id, CSRF check, raw-body HMAC-SHA256 (`401` on invalid signature).
- [x] **NFR-08 (GDPR):** Scheduled anonymization test for customers inactive `> 36 months` while preserving tax invoices.
- [x] **NFR-09 (Warehouse Usability):** All warehouse views operable strictly via keyboard/HID scanner without a mouse, font size `>= 16px`, scan response `< 500 ms`.
- [x] **NFR-10 (Audit Immutability):** Zero edit/delete endpoints or UI controls + PostgreSQL trigger blocking `UPDATE`/`DELETE` on `audit_logs`.
- [x] **NFR-11 (Czech Localization):** UI, PDFs, and customer notifications rendered in Czech with `1 234,50 Kč` currency formatting.
- [x] **NFR-12 (Runtime Configurability):** Updating rule points, thresholds, and timer durations in Admin UI applies immediately without redeployment.
- [x] **NFR-13 (Monitoring):** Integration failure or overdue unpicked timer triggers administrator alert within 5 minutes.

---

## 13. Reference Code & Interface Contracts

### 13.1 Frontend MVP Pattern (`BasePresenter` + `usePresenter` + Passive `View`)

Follow this exact contract so every `Presenter` remains framework-agnostic and unit-testable in `Vitest`:

```typescript
// src/presenters/BasePresenter.ts
export type Listener = () => void;

export abstract class BasePresenter<TState> {
  private state: TState;
  private readonly listeners = new Set<Listener>();

  protected constructor(initialState: TState) {
    this.state = initialState;
  }

  public getState = (): TState => this.state;

  public subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  protected setState(patch: Partial<TState> | ((prev: TState) => TState)): void {
    this.state =
      typeof patch === "function"
        ? (patch as (prev: TState) => TState)(this.state)
        : { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  public dispose(): void {
    this.listeners.clear();
  }
}
```

```typescript
// src/presenters/usePresenter.ts
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { BasePresenter } from "./BasePresenter";

export function usePresenter<TPresenter extends BasePresenter<TState>, TState>(
  factory: () => TPresenter,
): [TState, TPresenter] {
  const presenterRef = useRef<TPresenter | null>(null);
  if (presenterRef.current === null) {
    presenterRef.current = factory();
  }
  const presenter = presenterRef.current;
  const state = useSyncExternalStore(presenter.subscribe, presenter.getState);

  useEffect(() => () => presenter.dispose(), [presenter]);
  return [state, presenter];
}
```

### 13.2 Canonical JSON Payloads for External Interfaces (`IF-01`, `IF-02`, `IF-06`)

#### `IF-01`: `POST /api/orders` (Header `X-API-Key`)
```json
{
  "eshopOrderId": "ESHOP-2026-000842",
  "paymentMethod": "ONLINE",
  "carrierCode": "PPL",
  "isLimitedDrop": false,
  "customer": {
    "email": "jan.novak@example.cz",
    "phone": "+420777123456",
    "firstName": "Jan",
    "lastName": "Novák"
  },
  "shippingAddress": {
    "street": "Václavské náměstí 1",
    "city": "Praha",
    "postalCode": "11000",
    "country": "CZ"
  },
  "billingAddress": {
    "street": "Václavské náměstí 1",
    "city": "Praha",
    "postalCode": "11000",
    "country": "CZ"
  },
  "items": [
    { "sku": "MERCH-HOODIE-BLK-L", "quantity": 1, "unitPrice": "1290.00" },
    { "sku": "MERCH-TEE-WHT-M", "quantity": 2, "unitPrice": "590.00" }
  ]
}
```

#### `IF-02`: `POST /api/webhooks/payment` (Headers `X-Signature: sha256=<hex>`, `X-Timestamp: <unix_sec>`)
```json
{
  "externalId": "PAY-99281736",
  "orderId": "0195f3e0-7c4a-7000-8000-000000000001",
  "amount": "2470.00",
  "status": "PAID"
}
```

#### `IF-06`: `POST /api/webhooks/carrier` (Headers `X-Signature: sha256=<hex>`, `X-Timestamp: <unix_sec>`)
```json
{
  "externalEventId": "CARRIER-EVT-551920",
  "trackingNumber": "PPL8849201928",
  "event": "DELIVERED",
  "occurredAt": "2026-12-08T14:30:00Z",
  "collectedCodAmount": null
}
```

### 13.3 PostgreSQL Append-Only Audit Trigger (`NFR-10`)

Include directly in the initial Alembic migration:

```sql
CREATE OR REPLACE FUNCTION forbid_audit_logs_mutation()
RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'Audit logs are immutable (NFR-10): % is forbidden on audit_logs', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION forbid_audit_logs_mutation();
```

### 13.4 Traceability Matrix (`TO-BE` BPMN → OrderHub Implementation)

| TO-BE ID | BPMN Process Element | OrderHub Service / Presenter Layer | Covered FR / UC |
| :--- | :--- | :--- | :--- |
| `E01` | Order received | `POST /api/orders` → `OrderIntakeService` | `FR-01` |
| `T01`, `G01` | Check availability & reserve stock | `StockReservationService.reserve_all_or_nothing()` | `FR-02`, `FR-34` |
| `T02` | Send apology and cancelation | `OrderIntakeService` + Outbox `SEND_NOTIFICATION` | `FR-03`, `FR-33` |
| `G02`, `E02`, `E03`, `T03` | Payment routing, webhook & 30m timeout | `PaymentService` + Worker `TM01_PAYMENT_TIMEOUT` | `FR-04`..`FR-07`, `FR-33` |
| `T04`, `G03` | Evaluate order risk & Triage outcome | `RiskScoringEngine` + `OrderTriageService` | `FR-08`..`FR-11`, `FR-36` |
| `T05`, `E04`, `E05`, `T06` | COD SMS/email verification & 2h timeout | `CodVerificationService` + Worker `TM02_COD_TIMEOUT` | `FR-12`..`FR-14`, `FR-33` |
| `T07`, `G04`, `T08` | Review exception / Approve or Cancel | `ExceptionService` + `ExceptionDetailPresenter` | `FR-15`..`FR-20`, `UC-01` |
| `G05`, `T09` | Parallel prep split & Carrier API booking | `PreparationService` + Worker `BOOK_CARRIER` (`IF-05`) | `FR-21`, `FR-22`, `UC-02`, `UC-03` |
| `T10` | Pick goods and scan barcodes | `WarehousePickingService` + `PickingPresenter` | `FR-23`, `FR-24`, `FR-37`, `UC-02` |
| `T11`, `G05 Join`, `T12` | Pack shipment, Join & Auto-print label | `WarehousePackingService` + `PackingPresenter` + `IF-07` | `FR-25`..`FR-27`, `FR-33`, `UC-03` |
| `T13` | Hand over shipment to carrier | `CarrierHandoverService` + `HandoverPresenter` (PDF) | `FR-28`, `UC-04` |
| `E06`, `T14` | Delivery confirmed, deduct stock & invoice | `CarrierWebhookService` + `InvoicingService` (`IF-06`, `IF-08`) | `FR-29`, `FR-30`, `FR-33`, `FR-34` |
| `E07`, `T15` | Shipment returned, restock & update score | `ReturnService` + `ReturnIntakePresenter` | `FR-31`, `FR-32`, `FR-34`, `UC-05` |
