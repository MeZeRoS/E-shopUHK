# For macOS and Linux. On Windows use scripts/*.ps1.
# Needs PostgreSQL 16+ and the databases named in backend/.env.
.PHONY: setup api worker web check e2e

setup:
	cd backend && uv sync && uv run python -m scripts.init_env
	cd backend && uv run alembic upgrade head && uv run python -m scripts.seed_dev_data
	cd frontend && npm ci

api:
	cd backend && uv run uvicorn app.main:app --reload --reload-dir app --port 8000

worker:
	cd backend && uv run python -m app.worker

web:
	cd frontend && npm run dev

check:
	cd backend && uv run ruff check . && uv run mypy app && uv run pytest -q
	cd frontend && npm run typecheck && npm run lint && npm run test -- --run

e2e:
	cd frontend && npm run test:e2e
