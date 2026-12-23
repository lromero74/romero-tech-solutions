# Local development

## Local Dev (mac)

Working copy: `/Users/louis/RomeroTechSolutions/romero-tech-solutions` (moved out of `~/New/01_Projects/` on 2026-09-11). The old path is a reverse shim.

The legacy local-dev path (`./restart-services.sh`) still exists but is no longer the production deploy path. Use it for laptop development; fedora.local is the production environment.

```bash
npm run dev                          # Vite frontend (HMR)
cd backend && node server.js         # Backend, requires backend/.env locally
```
