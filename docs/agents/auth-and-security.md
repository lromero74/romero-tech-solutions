# Auth and security

## Auth & Security

### Authentication
- Server-side sessions: HttpOnly `sessionToken` cookie (an `Authorization: Bearer <session token>` header is also accepted). No third-party identity provider
- Session validation in `authMiddleware.js`
- MFA: TOTP via `otplib`, trusted-device tokens (90-day skip)
- Magic-link login flow: `/agent-magic-login`, `/trial-magic-login`

### Authorization
- RBAC: `permissions` → `role_permissions` → `roles` → `employee_roles` → `employees`
- One role per employee in practice
- Frontend: `usePermission()` hook
- Backend: `requirePermission('<key>')` middleware

### CSRF
- Library: `csrf-csrf` (double-submit pattern)
- Cookie: `__Host-csrf` in production, `csrf-token` in dev
- `SameSite=Lax` (NOT Strict — Strict broke cross-subdomain XHR; the v1.101.99 fix)
- Header: `x-csrf-token`
- Identifier: `${req.ip}-${user-agent}` — stable per browser. (NOT the cookie value itself; that was the v1.101.101 bug.)

### Intrusion / Rate-Limiting Layers
1. App-level rate limiters in middleware (per-IP, per-endpoint)
2. The app writes `[BAN] <ip> reason=<event>` to the log file named by `INTRUSION_LOG_PATH` on threshold trips.
3. fail2ban jails on the host read that log. Current jail names, ban times and verification status are kept in private ops notes, not in this public repo.
4. RTS traffic does not pass through host nginx (Cloudflare Tunnel → :3001/:3005).

Admin UI: `Security & Permissions → Intrusion Jails`.
