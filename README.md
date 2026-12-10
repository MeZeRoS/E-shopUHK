# OrderHub

OrderHub processes orders of a merchandise e-shop, from the moment an order arrives to its delivery and invoice, or its return. It reserves stock, checks payments, scores risk, guides the warehouse through picking, packing and handover, and sends problem orders to a person.

- **Backend:** Python 3.12, FastAPI, PostgreSQL, and a background worker for timers and outgoing calls
- **Frontend:** React 19 and TypeScript, split into Model, View and Presenter
- **Specification:** [CLAUDE.md](CLAUDE.md), with the checklist of acceptance criteria in section 12
- **Internal API:** [docs/api-contract.md](docs/api-contract.md)

Everything runs on your computer, without Docker or Redis. No real email, SMS, payment, carrier or printer is connected: whatever OrderHub would send is saved to files in `backend/var/`.

## 1. What you need

| Program | Version | Install on Windows |
|---|---|---|
| PostgreSQL | 16 or newer | [postgresql.org/download](https://www.postgresql.org/download/windows/) |
| uv (installs Python packages, and Python 3.12 if it is missing) | current | `winget install astral-sh.uv` |
| Node.js | 20.19 or newer | `winget install OpenJS.NodeJS.LTS` |

You don't need your PostgreSQL password. OrderHub uses only the installed programs and creates its own database server in the `.pgdata` folder, on port 5433. Databases you already have are not touched.

## 2. First-time setup (Windows)

Open PowerShell in the project folder and run:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
```

This installs the packages, creates `backend\.env` with random local secrets, and prepares the database with demo products and accounts. It is safe to run again.

## 3. Start and stop

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
```

Three windows open: the API, the worker and the web app. Then go to **http://localhost:5173**. The API uses port 8000, or the first free port from 8010 if another program has it.

To stop, press `Ctrl+C` in each of the three windows, then stop the database:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\db.ps1 stop
```

## 4. Demo accounts

The password of every account is `OrderHub-demo-2026`.

| Email | Role | Sees |
|---|---|---|
| `manager@orderhub.example` | Order Manager | Exceptions, orders, KPI |
| `manager2@orderhub.example` | Order Manager | The same, for trying two managers at once |
| `sklad@orderhub.example` | Warehouse worker | Picking, packing, handover, returns |
| `admin@orderhub.example` | Administrator | Configuration and audit log; exceptions, orders and KPI |

These accounts are for local use only. The interface is Czech; the **EN** button in the header switches it to English.

## 5. Try it: one order from start to finish

A command-line script plays the outside world: the e-shop, the payment gateway and the carrier. Run it from the `backend` folder while OrderHub is running:

```powershell
cd backend
```

**1. Send an order.** The script prints its number. Use your number wherever the steps say `2026-000001`.

```powershell
uv run python -m scripts.demo order --scenario cod
```

**2. Print the codes to scan**, the expected weight and the tracking number:

```powershell
uv run python -m scripts.demo eans 2026-000001
```

**3. Prepare it in the warehouse.** Sign in as `sklad@orderhub.example`. Without a barcode scanner, press `F6`, type the code and press `Enter`.

1. **Picking:** enter the EAN of each item once per piece, then press `Enter` again to complete.
2. **Packing** (`Alt+2`): enter the order number, choose the packaging with `↑` `↓`, type the weight and press `Enter`. The label "prints" within a few seconds, as a PDF in `backend\var\`.
3. **Handover** (`Alt+3`): choose the carrier with `↑` `↓`, enter the tracking number, then press `Enter` again to confirm. Pressing `Enter` once more opens the handover protocol as a PDF.

**4. Report the delivery.** The order becomes delivered and gets its invoice.

```powershell
uv run python -m scripts.demo deliver 2026-000001
```

**5. Look at the result.** Sign in as `manager@orderhub.example`, open **Objednávky** (Orders) and the order. You'll find its history, messages and invoice.

### Other situations

| Command, after `uv run python -m scripts.demo` | What happens |
|---|---|
| `order --scenario online` | Waits 30 minutes for payment, then is cancelled |
| `pay 2026-000001` | Pays an online order |
| `pay 2026-000001 --amount 100` | Pays a wrong amount, which opens an exception |
| `order --scenario cod-confirm` | The customer must confirm within 2 hours, using the link in the message |
| `order --scenario risky` | Goes to the Order Manager as an exception |
| `order --scenario out-of-stock` | Is cancelled at once, with an apology email |
| `return 2026-000001` | Reports a handed-over parcel as returned, for the Returns screen |
| `messages` | Prints the latest emails and SMS, including the confirmation link |

Add `--carrier ZASILKOVNA` or `--carrier DPD` to `order` for another carrier than PPL.

### Prepared data for a presentation

This replaces **all** local orders with about 45 prepared ones: delivered, returned and cancelled orders, seven open exceptions, orders waiting for payment or confirmation, and work on every warehouse screen.

1. Close the worker window, so it can't act on orders while they are being created.
2. Run this in the `backend` folder:

   ```powershell
   uv run python -m scripts.seed_defense_scenarios --reset
   ```

3. Start the worker again: `uv run python -m app.worker`, also in `backend`.

The script prints the order numbers for each case, EANs and tracking numbers to scan, and links to confirm the two COD orders. Keep that output, because the links are not shown again. Everyone has to sign in again afterwards.

The order waiting for a label (Pack #3) never gets one, so only show it.

## 6. Using OrderHub by role

### Order Manager

- **Exceptions** lists problem orders, oldest first. Orders past the 4-working-hour limit are red.
- Press **Claim** to take one. Others then see it as read-only with your name.
- The detail shows the risk score rule by rule, the address differences, the payments and the customer's history. You can log a call or email with the customer.
- **Approve** continues the order. **Reject** needs a reason, cancels the order, releases the stock and refunds online payments. **Return to queue** gives it up.

| Exception | Why it happens | What approving does |
|---|---|---|
| `RIZIKO` | Risk score of 70 or more | Sends the order to the warehouse |
| `PLATBA_NESOULAD` | The wrong amount was paid or collected | Accepts the difference |
| `CHYBI_ZBOZI` | An item is missing from its shelf | Returns the order to picking |
| `INTEGRACE` | A carrier, printer, email or other call failed four times, or was refused | Tries the failed calls again |

### Warehouse worker

Every screen works without a mouse. A USB or Bluetooth scanner that acts as a keyboard and sends `Enter` works without clicking into a field first. A high beep means a correct scan, two low buzzes mean an error.

| Screen | Keys |
|---|---|
| All | `Alt+1` to `Alt+4` switch screens, `F6` type a code, `Esc` cancel |
| Picking | `Enter` complete, `F2` next order, `↑` `↓` select an item, `F8` missing item, then `F9` to confirm |
| Packing | `↑` `↓` packaging, `Enter` pack, `F9` accept a weight more than 20 % off, `F4` reprint, `F2` next order |
| Handover | `↑` `↓` carrier, `Enter` confirm, `F9` leave unscanned parcels behind, `F2` reload |
| Returns | `↑` `↓` select, `←` `→` fewer or more damaged pieces, `Enter` open or close, `F9` take in a parcel the carrier has not reported yet, `F2` next |

### Administrator

- **Configuration** changes rule points, limits, timers, working hours, disposable email domains and the blacklist. Changes apply to the next order, without a restart.
- **Audit log** shows who changed what. Search by order number to see one order's history. There is no way to edit or delete records, and the database refuses it too.

## 7. Tests

Run every check:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\check.ps1
```

The first run downloads a test browser. Add `-SkipE2E` to leave out the browser tests. The tests use their own databases, so your demo orders stay.

| Part | Folder | Command |
|---|---|---|
| Backend | `backend` | `uv run pytest -q` |
| Presenters and models | `frontend` | `npm run test -- --run` |
| Browser (UC-01 to UC-05) | `frontend` | `npm run test:e2e` |

## 8. macOS and Linux

These steps have not been tested; development and testing took place on Windows.

1. Create a PostgreSQL role and the databases `orderhub_dev`, `orderhub_test` and `orderhub_e2e`.
2. Run `cd backend && uv sync && uv run python -m scripts.init_env`, then change both database addresses in `backend/.env` to match your server.
3. Run `make setup`, then `make api`, `make worker` and `make web`, each in its own terminal.
4. For tests, run `make check`. Before the first `make e2e`, run `npx playwright install chromium` in `frontend`.

## 9. Troubleshooting

| Problem | Solution |
|---|---|
| "PostgreSQL 16+ was not found" | Set the `PG_BIN` variable to PostgreSQL's `bin` folder, for example `$env:PG_BIN = 'D:\PostgreSQL\18\bin'` |
| The database does not start | Read `.pgdata\server.log`. Another program may be using port 5433 |
| The page says the server is unavailable | Check the API window for errors, then open http://localhost:5173/api/health/ready |
| Labels, messages or timers do nothing | The worker window must be running |
| Port 5173 is in use | OrderHub may already be running. Otherwise close the program that uses the port |
| "Too many requests" at login | Wait a minute. The limit is 10 attempts per minute |
| You want to start again with empty data | Stop everything including the database, delete `.pgdata` and `backend\var`, and run the setup again. **This deletes all local orders** |

## 10. Project structure

```text
backend/app/domain/      Business rules: order states, risk score, working hours
backend/app/services/    Use cases: intake, payments, exceptions, warehouse, invoicing
backend/app/db/          Tables, locking and the job queue
backend/app/api/         HTTP endpoints, login, roles, signatures
backend/app/adapters/    Local stand-ins for email, carrier, printer and others
backend/app/worker.py    Timers, outgoing calls and retries
frontend/src/models/     API calls, scanner and sound
frontend/src/presenters/ Screen logic, without React
frontend/src/views/      Display only
scripts/                 Setup, start, database and checks for Windows
```

## 11. Known limits

**Before real use**

- Real services need their own adapters for the interfaces in `backend/app/ports/`. Until then nothing is really sent, charged, refunded or printed.
- The seller on invoices is fictional, and prices are assumed to include 21 % VAT. The ISDOC export has not been checked against the official schema.
- Set `ENVIRONMENT=production`, `COOKIE_SECURE=true`, your public address and your own secrets in `backend/.env`, and serve the built web app over HTTPS from the same address as the API, with its own security headers.
- Login and confirmation limits are counted separately in each API process.
- Physical scanners, sound and paper printing have not been tested.

**How it behaves**

- When an order with a missing item is rejected, its stock is released, as the specification says. There is no stock correction, so the missing piece can be sold again.
- Cancelling an order does not cancel a parcel already booked with the carrier.
- A returned order that was paid online is not refunded automatically.
- Two warehouse workers can be offered the same order. One of them skips it with `F2`.
- An order must not list the same SKU twice; it has to use the quantity instead.
- Risk rule descriptions stay Czech in the English interface.
- Customers cannot cancel orders themselves. The specification excludes this (`FR-38`).
