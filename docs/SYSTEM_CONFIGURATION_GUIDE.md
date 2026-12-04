# System Configuration Guide

**Template File:** `/.env.example`  
**Security Rule:** Secrets must be injected via GCP Secret Manager / deployment runtime environment variables — never committed to source control or `.env` files in production.

## 1. Environment Variables Reference

| Variable | Required In Production | Default / Format | Purpose |
|---|---|---|---|
| `NODE_ENV` | **Yes** (`production`) | `development` | Enables strict production fail-fast guards (mandatory secrets, mandatory PostgreSQL, zero local `.json` fallback, sanitized 500 errors) |
| `PORT` | Optional | `3000` | Express HTTP listen port |
| `CORS_ORIGIN` | **Yes** | Comma-separated origins (e.g. `https://app.tdnu.edu.vn`) | Explicit CORS allowlist for cross-origin credentialed requests |
| `AUTH_TOKEN_SECRET` | **Yes** (≥ 32 chars) | Ephemeral random key in dev only | HMAC-SHA256 signing key for portal session tokens |
| `SESSION_SECRET` | **Yes** (≥ 32 chars) | — | Independent production session secret verified at startup |
| `DATABASE_URL` | Alternative to `SQL_*` | `postgres://...` | Full PostgreSQL connection URI |
| `SQL_HOST` | **Yes** (if no `DATABASE_URL`) | Cloud SQL Unix socket (`/app/cloudsql/...`) or IP/hostname | PostgreSQL host or Cloud SQL Auth Proxy socket path |
| `SQL_PORT` | Optional | `5432` | PostgreSQL TCP port |
| `SQL_USER` | **Yes** (if no `DATABASE_URL`) | — | PostgreSQL username |
| `SQL_PASSWORD` | **Yes** (if no `DATABASE_URL`) | — | PostgreSQL password |
| `SQL_DB_NAME` | **Yes** (if no `DATABASE_URL`) | — | PostgreSQL database name |
| `SQL_SSL` | Optional (`true` recommended on TCP) | Forced `true` on TCP in production | Enables TLS with `rejectUnauthorized: true` on TCP connections; bypassed automatically on Cloud SQL Auth Proxy Unix sockets (which use proxy mTLS) |
| `SQL_SSL_CA` | Optional | PEM string or file path | Custom CA certificate for TCP TLS verification |
| `SQL_POOL_MAX` | Optional | `20` (valid range `2..100`) | Maximum concurrent connections in `pg.Pool` |
| `CLOUDINARY_CLOUD_NAME` | Optional | — | Cloudinary cloud name for student avatars/documents |
| `CLOUDINARY_API_KEY` | Optional | — | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Optional | — | Cloudinary API secret |

## 2. Removed Legacy Configuration

Unused Firebase client/admin environment variables (`FIREBASE_*`, `VITE_FIREBASE_*`) and `GEMINI_API_KEY` were removed from `.env.example` during Phase 3.11 configuration review because those integrations are not used by the active runtime.

## 3. Application-Level Configuration (`/api/system-config`)

Editable by `ADMIN` via `PUT /api/system-config`: institution branding (`schoolName`, `schoolCode`, `campusAddress`, `adminName`, `adminUnit`, `hotline`, `contactEmail`, `supportHours`), holiday theme mode (`AUTO`, `DEFAULT`, `TET`, etc.), and validated `http(s)://` social links (`facebookUrl`, `tiktokUrl`, `zaloUrl`).
