# Release

## Versioning & Release

`/shipit` is the release command. Reference `.claude/commands/shipit.md`.

The flow:
1. Pre-flight: `git status`, `git diff --stat`, `npx tsc --noEmit`
2. Bump three version files
3. Commit
4. Tag `vX.Y.Z`
5. Push origin main + tag
6. On fedora.local: confirm the checkout is clean at the previous tag, `git pull --ff-only origin main`, build in `rts-box`, `systemctl --user restart rts rts-frontend`, orphan check
7. Verify: `curl https://romerotechsolutions.com/version.json`, `/api/health`, `systemctl --user is-active rts rts-frontend`
