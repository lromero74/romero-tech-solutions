# Stack and structure

## Tech Stack

| Layer | Stack |
|---|---|
| Frontend | React 19 + TypeScript + Vite + Tailwind CSS v4 |
| Backend | Node.js 20+ + Express 5 (ES modules — `.js` with `import`/`export`) |
| Database | PostgreSQL 16 (dedicated instance in the `rts-box` distrobox on fedora.local, port 5434) |
| WebSocket | socket.io |
| Auth | JWT bearer tokens + RBAC + AWS Cognito (some flows) |
| Payments | Stripe (live mode) |
| Email | AWS SES (transactional via SMTP) |
| SMS | Twilio |
| Push | VAPID web push |
| Hosting | fedora.local (`rts-box` distrobox; user units `rts` + `rts-frontend`) |
| Ingress / SSL | Cloudflare Tunnel; TLS terminates at Cloudflare's edge (no local cert) |

## Project Structure

```
backend/
├── server.js                # Express app, middleware chain, route mounting
├── config/
│   └── database.js          # Pg pool init, secrets-manager fallback (off in prod)
├── middleware/
│   ├── authMiddleware.js    # JWT validation → req.session.userId
│   ├── permissionMiddleware.js  # requirePermission('<key>') factory
│   ├── security.js          # adminIPWhitelist (currently disabled), securityHeaders
│   └── ...                  # rate limiters, CSRF helpers, sanitization
├── services/
│   ├── permissionService.js # RBAC: user → role → permission resolution
│   ├── emailService.js      # SES SMTP (transactional)
│   ├── workflowEmailService.js  # Workflow-specific notifications (uses same SES)
│   ├── alertEscalationService.js
│   ├── websocketService.js
│   └── ...
├── routes/
│   ├── auth.js              # login/signup/MFA/refresh/magic-link (most pre-auth)
│   ├── public.js            # public read-only endpoints
│   ├── admin.js             # mounts admin/* sub-routers, gates with auth + permission
│   ├── admin/*.js           # employees, businesses, services, system settings, etc.
│   ├── client/*.js          # client-side endpoints (dashboard, scheduler, files, payments)
│   ├── security.js          # /api/security — fail2ban jail UI + security stats
│   ├── agents.js            # RTS monitoring agent endpoints
│   └── ...
├── utils/
│   ├── timezoneUtils.js     # Pacific wall-clock conversion (DST-correct)
│   ├── securityMonitoring.js  # Security event logger + fail2ban [BAN] hand-off
│   └── ...
├── migrations/              # Sequential SQL migrations (NNN_name.sql)
└── certs/                   # SSL CA bundles

src/
├── App.tsx                  # Top-level router (currentPage state, page selector)
├── main.tsx                 # ReactDOM root + ErrorBoundary
├── components/
│   ├── admin/
│   │   ├── shared/AdminViewRouter.tsx  # Big switch over admin views
│   │   ├── AdminBusinesses.tsx, AdminEmployees.tsx, ...
│   │   └── ...
│   ├── client/              # /clogin dashboard components
│   └── shared/              # Cross-flow components
├── contexts/
│   ├── EnhancedAuthContext.tsx  # Auth state for both employees and clients
│   ├── PermissionContext.tsx    # Permission cache, WebSocket-driven updates
│   ├── AdminDataContext.tsx     # Admin data fetch + WebSocket-driven updates
│   ├── ThemeContext.tsx         # Light/dark theme + themeClasses helpers
│   └── ...
├── hooks/
│   ├── usePermission.ts     # checkPermission() based on PermissionContext
│   ├── useVersionCheck.ts   # Cache-bust + reload toast on version change
│   └── admin/               # Per-section filter/handler hooks
├── services/
│   ├── apiService.ts        # Fetch wrapper: CSRF token, credentials:include, auth header
│   ├── authService.ts
│   ├── agentService.ts
│   └── ...
├── utils/
│   └── routing.ts           # path → AppPage and back
└── types/
```

```
service.sh                   # LEGACY testbot lifecycle script — do not use on fedora.local
.claude/                     # Slash commands + agents (siblings of AGENTS.md)
```

**Dependency direction:**
- Backend: services standalone → routes depend on services + middleware → middleware standalone. Never the reverse.
- Frontend: contexts standalone → hooks consume contexts → components consume both. Never the reverse.
