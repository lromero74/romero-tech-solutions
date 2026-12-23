# Workflow and documents

## Workflow Commands

User-invoked slash commands in `.claude/commands/`:

| Command | When to use |
|---------|-------------|
| `/primer` | Start of a new conversation — load full project context |
| `/generate-prp <feature>` | Before building a non-trivial feature — research and plan first |
| `/execute-prp <name>` | Implement a feature from its PRP document |
| `/whitebox <area>` | Audit a specific area for security, perf, code quality |
| `/code-quality <focus>` | Multi-agent code-quality sweep (general / security / testing / architecture / dead-code / dst) |
| `/spaghetti-check [scope] [--fix]` | File size + dependency direction + complexity audit |
| `/shipit` | Full release: bump versions, commit, tag, push, deploy |

**Proactively-called agents** (in `.claude/agents/`):
- `validation-gates` — type-check + syntax-check + size/dep-direction sanity, after implementations
- `test-auditor` — verify new code has tests; write missing tests with proper mocks
- `regression-check` — diff for deleted code / changed contracts / version mismatch / DST patterns, before /shipit
- `multiuser-security` — auth + tenant-isolation audit after auth/route/query changes
- `code-hygiene` — dead code / hardcoded values / docs / error handling / DST anti-patterns

**When Claude should suggest a PRP**: task touches 3+ files, new tables/migrations, or multiple valid approaches. Suggest `/generate-prp` before diving in.

**When Claude should suggest a whitebox**: after a significant feature ships, especially auth, billing, scheduler, multi-tenant data paths.

## Continuity Journal

`.claude-musings.md` and `.claude-musings-essentials.md` are Claude's private cross-session notes. They are git-ignored and intentionally NOT tracked (this repo is public). They live only on Louis's Mac checkout.

## Key Documents

| Document | Purpose |
|---|---|
| `AGENTS.md` | Start here: rules and map to `docs/agents/` |
| `docs/DEFERRED_WORK.md` | Proposals awaiting Louis's go-ahead — read at session start and ask |
| `.claude-musings.md` | Private continuity journal (git-ignored, local only) |
| `service.sh` | LEGACY testbot lifecycle script (do not use on fedora) |
| `.claude/commands/*.md` | Slash commands |
| `.claude/agents/*.md` | Proactively-called agents |
| `backend/migrations/` | All schema migrations (sequential) |
| `~/.claude/ref/prod-locations.md` | Where each app runs (fedora.local registry) |
