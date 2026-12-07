Execute the full "Ship It" release process for Romero Tech Solutions.

**Where prod is (verified 2026-12-05):** `fedora.local`, user units `rts` (backend :3001) and `rts-frontend` (`serve` of `dist/` on :3005), both running inside the `rts-box` distrobox. testbot, Lightsail (`rts-ls`) and Amplify are all DEAD — never ssh to them. Prod dir `~/romero-tech-solutions` on fedora.local is a real git checkout (`origin` = GitHub, branch `main`; at v1.113.0 on 2026-12-05) — deploy with `git pull --ff-only`. (A 2026-09 note said it had no `.git`; that is no longer true.) Re-read `~/.claude/ref/prod-locations.md` if this looks stale.

Follow every step exactly:

1. **Pre-flight checks** (on mac, in project root `/Users/louis/RomeroTechSolutions/romero-tech-solutions`):
   ```bash
   git fetch --all --tags
   git status
   git diff --stat
   npm run build        # REAL gate (root `tsc --noEmit` checks nothing: tsconfig.json has files:[]; tsconfig.app.json has ~1500 pre-existing errors)
   ```
   - STOP if `origin/main` moved past your local base (other agents and a cloud Muse agent push here). Note the base SHA.
   - Run the tests for what you changed (`cd backend && node --test <files>`; `npx jest <files>`) with zero failures AND zero warnings.
   - Review all diffs. Confirm nothing was accidentally deleted (CLAUDE.md rule: compare with `git diff` before committing).
   - The tree usually has unrelated dirt that is NOT part of a release: `.claude-musings*.md`, `AGENTS.md`, `CLAUDE.md`, untracked `scripts/*`, `.claude/worktrees/`. Never `git add -A`; stage only the release's files by name.

2. **Determine version bump** from the latest tag (`git tag | sort -V | tail -3`):
   - Patch (X.Y.Z+1): bug fixes, code quality, small tweaks
   - Minor (X.Y+1.0): new features, new endpoints, new UI
   - Major (X+1.0.0): breaking changes (user specifies)

3. **Bump ALL THREE version files in lockstep** (CLAUDE.md rule):
   - `package.json` → `"version"` field
   - `public/version.json` → `"version"` field (drives client-side version check / reload prompt)
   - `src/hooks/useVersionCheck.ts` → `CURRENT_VERSION` constant
   Then run `npm install --package-lock-only --ignore-scripts` so `package-lock.json` syncs (it can drift by many versions; extra optional dev-only entries appearing is normal) and stage it with the rest.

3b. **Changelogs — two distinct audiences, both shown from the clickable version label in the app header** (Louis's standing rule; a jest guard fails if the staff list is stale):
   - **Staff changelog** `src/data/changelog.ts`: add a NEW TOP ENTRY for this version (required for every user-facing release). Plain language for the owner/staff, no code jargon, no secrets or hostnames; invisible work reads "Security and reliability improvements". `changelog[0].version` must equal `CURRENT_VERSION`.
   - **Client changelog** `src/data/clientChangelog.ts`: add an entry ONLY if clients of the `/clogin` portal would notice or need to know. No "sausage" (no technical terms, nothing staff-side), short friendly lines, English AND Spanish (`{en, es}`) per item. Releases with nothing client-visible are left out (no filler). New label/UI strings in the client modal use translation keys (migration pattern 088/107).
   - After deploy, confirm the new version shows in both dashboard headers (staff and client) and that `https://romerotechsolutions.com/version.json` matches.

4. **Database check**: if migrations in `backend/migrations/` changed, back up first. Prod DB is Postgres 16 inside `rts-box` on fedora.local, port **5434**, db `romerotechsolutions`, role `romero_app` (password is `DB_PASSWORD` in `~/romero-tech-solutions/backend/.env` on fedora.local — never print or commit it):
   ```bash
   ssh fedora.local 'distrobox enter rts-box -- bash -lc "set -a; . ~/romero-tech-solutions/backend/.env; set +a; PGPASSWORD=\$DB_PASSWORD pg_dump -h localhost -p 5434 -U romero_app romerotechsolutions > ~/rts-pre-migrate-\$(date +%s).sql"'
   ```
   Run migrations with the existing tooling in `backend/scripts/`, against prod only after the backup file exists and is non-empty.

5. **Commit** the version bumps + the release's code changes together in a single commit (`git add <named files>`, never `-A`):
   ```bash
   git commit -m "vX.Y.Z: <concise summary>"
   ```
   A gitleaks pre-commit hook runs; it must report no leaks.

6. **Tag the version** (semantic, three-part — CLAUDE.md rule):
   ```bash
   git tag -a vX.Y.Z -m "vX.Y.Z: <summary>"
   ```

7. **Push main + tag** (re-fetch first; STOP if the base moved):
   ```bash
   git push origin main
   git push origin vX.Y.Z
   ```

8. **Deploy to fedora.local** (git checkout on prod; pull the tag you just pushed):
   a. **Verify prod's base first** (read-only): `ssh fedora.local 'cd ~/romero-tech-solutions && git fetch -q origin && git log -1 --format="%h %s" && git status --short | grep -v "^??"'`. HEAD must be the previous release and tracked files must be clean (untracked extras like `scripts/backup-fedora.sh` are normal). If HEAD is unexpected or tracked files are modified, STOP and investigate — prod may carry hotfixes (tags never equal prod state for certain; compare content if in doubt).
   b. Pull: `ssh fedora.local 'cd ~/romero-tech-solutions && git pull --ff-only origin main'`. If it refuses because untracked files would be overwritten (this release commits a path that exists untracked on prod), remove/rename that untracked copy deliberately after checking it is identical, then retry. Never `git reset --hard` or `git clean` on prod without the user's say-so.
   c. Frontend (any `src/` or `public/` change, which includes every version bump): build inside the box:
      ```bash
      ssh fedora.local 'distrobox enter rts-box -- bash -lc "cd ~/romero-tech-solutions && npm run build"'
      ```
      Run `npm install` in the box first only if `package.json` dependencies changed (node_modules is already present).
   d. **Restart safely (learned 2026-12-05: unit stop/restart does NOT reap the `npx serve` children inside `rts-box`, and `rts-watchdog` races manual restarts, creating duplicate/orphan processes).** Use this sequence instead of a bare `systemctl --user restart`:
      ```bash
      ssh fedora.local 'systemctl --user stop rts-watchdog.timer'                 # 1. pause the watchdog so it cannot race you
      ssh fedora.local 'systemctl --user stop rts-frontend rts'                    # 2. (backend-only release: just rts; frontend-only: just rts-frontend)
      # 3. kill leftovers INSIDE the box, matched by what they are, never by a broad pattern:
      ssh fedora.local 'distrobox enter rts-box -- ps -eo pid,lstart,cmd | grep -E "serve dist -s -l tcp://0.0.0.0:3005|bin/serve dist" | grep -v grep'   # review the list, then kill -9 those PIDs only
      ssh fedora.local 'systemctl --user start rts rts-frontend; sleep 15'          # 4. start once
      ssh fedora.local 'systemctl --user start rts-watchdog.timer'                 # 5. ALWAYS resume the watchdog (even if something failed above)
      ```
   e. **Orphan check (mandatory):** the process list in the box is HOST-WIDE (shared PID namespace), so other apps appear too — only act on RTS ones. Exactly one `node server.js` must own :3001 and exactly one `serve dist` tree must own :3005 (`ss -ltnp | grep -E ":(3001|3005) "`), and every RTS process must be newer than the restart. Never use `pkill -f` or a broad `kill` pattern: this host runs other production apps (ZenithGrid, SaltaVidas, funder-finder, worship-setlist, ...). After deploying, spot-check that other services still answer and `podman ps` shows no container recycled.
   f. `./service.sh` is the old testbot lifecycle script — do NOT use it on fedora.
   Prod deploys may trigger the auto-mode permission classifier; if a deploy command is denied, do not work around it — stop, report exactly what was blocked, and let the user approve or add a Bash permission rule.

9. **Post-ship verification** (report each result):
   ```bash
   curl -s https://romerotechsolutions.com/version.json          # must show the new version
   curl -s https://api.romerotechsolutions.com/api/health        # must be healthy
   ssh fedora.local 'systemctl --user is-active rts rts-frontend'
   ssh fedora.local 'journalctl --user -u rts --since "5 min ago" --no-pager | tail -30'   # check current time first; ignore old entries
   ```
   Also exercise the changed flow if there is a safe way to (no writes against prod data you don't own).

10. **If anything fails**: do not --amend the commit, do not force-push. Fix forward with a new commit + tag. The client version-check will auto-reload users to the fixed version.

Do NOT skip steps. End state: tagged on main, pushed to origin, fedora.local running the tagged files (hash-verified), all three version files aligned, services healthy, no orphan processes. Report exactly what you verified and what you did not.
