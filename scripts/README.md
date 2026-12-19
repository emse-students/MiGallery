# MiGallery Scripts

This folder contains utility scripts for development, maintenance, and deployment of MiGallery.

## Maintenance & Production

| Script                    | Description                                                               | Usage                          |
| :------------------------ | :------------------------------------------------------------------------ | :----------------------------- |
| `init-db.cjs`             | Initializes the SQLite database (creates tables and admin).               | `bun run db:init`              |
| `backup-db.cjs`           | Manual database backup (daily automatic backup is handled by the server). | `bun run db:backup`            |
| `cleanup-chunked-temp.js` | Cleans up orphaned temporary upload files.                                | `bun run cleanup:chunked-temp` |

## Development & Testing

| Script                 | Description                                                                                                                                                 | Usage                                                                |
| :--------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------- |
| `run-tests.mjs`        | Runs the full test suite (unit and integration).                                                                                                            | `bun run test`                                                       |
| `mock-immich.js`       | Simulates a local Immich server to test uploads without a real one.                                                                                         | `bun scripts/mock-immich.js`                                         |
| `test-with-server.mjs` | Runs tests by automatically starting a temporary server.                                                                                                    | `bun run test`                                                       |
| `create-api-key.cjs`   | Generates an API key; `--expires-days N` or `never`, 1 day by default for `admin`.                                                                          | `bun scripts/create-api-key.cjs [label] [scopes] [--expires-days N]` |
| `inspect-db.cjs`       | Debug tool to quickly view table contents.                                                                                                                  | `bun run db:inspect`                                                 |
| `access-aggregates.ts` | Read-only counts and digests of who opens which albums, staff and every viewer (no personal data). Bundle it for a container: `bun build ... --target=bun`. | `DATABASE_PATH=<db> bun scripts/access-aggregates.ts`                |

## Deployment & CI

| Script                | Description                                                 | Usage             |
| :-------------------- | :---------------------------------------------------------- | :---------------- |
| `wait-for-server.mjs` | Waits for the server URL to respond (used in `deploy.yml`). | CI internal       |
| `bun run package`     | Prepares a `.tgz` package ready for deployment.             | `bun run package` |

## Migration (one-time use)

| Script                          | Description                                                                            | Usage                                                       |
| :------------------------------ | :------------------------------------------------------------------------------------- | :---------------------------------------------------------- |
| `reset-users-for-authentik.cjs` | Deletes all users (CAS → Authentik migration, already executed).                       | `bun run db:reset-users`                                    |
| `migrate-export-db.cjs`         | Imports albums/permissions/logs from an old exported DB (migration, already executed). | `bun scripts/migrate-export-db.cjs <source.db> [target.db]` |
