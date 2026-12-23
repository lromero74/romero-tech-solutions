# Database

## Database & Migrations

- **Production DB** (fedora.local, `rts-box`, 127.0.0.1:5434): `romerotechsolutions` owned by `romero_app` (loopback only, password `DB_PASSWORD` in fedora's `backend/.env`).
- **Migrations**: `backend/migrations/NNN_name.sql`. Sequential numbering. Always include a comment block at the top explaining the change + companion code references.
- **Always back up before destructive migrations**:
  ```bash
  ssh fedora.local 'distrobox enter rts-box -- bash -lc "set -a; . ~/romero-tech-solutions/backend/.env; set +a; PGPASSWORD=\$DB_PASSWORD pg_dump -h localhost -p 5434 -U romero_app romerotechsolutions > ~/rts-pre-migrate-\$(date +%s).sql"'
  ```
- **Schema verification before any query code**: `scripts/table --sql "\d <table>"`.

## Database Quick Access

```bash
# Run SQL via the helper script
./scripts/table --sql "SELECT count(*) FROM employees;"

# Inspect schema
./scripts/table --sql "\d employees"
```
