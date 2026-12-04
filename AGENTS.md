# AGENTS.md

GTM CLI (`@dac-tech-team-tw/gtm-cli`) is a Deno + TypeScript + Cliffy CLI for Google Tag Manager API v2, maintained by `dac-tech-team-tw`.

## Where to Look

- **Tasks, version source of truth, lint/fmt/TS rules**: `deno.json`
- **CLI entry point, global flags (`--read-only`, `-v`, `-q`), error exit codes**: `src/main.ts`
- **User & agent command reference (flags, filters, export/diff, read-only)**: `src/agent-guide.md`, `README.md`
- **Auth & credential persistence (OAuth re-login, Service Account, rollback)**: `src/commands/auth.ts`, `src/utils/auth-persist.ts`
- **Release & npm platform-package pipeline**: `scripts/release.ts`, `.github/workflows/release.yml`, `npm/package.json`

## Verification

Run before committing or opening a PR:

```bash
deno task check && deno task lint && deno task test
```

## Conventions & Gotchas

- **Test permissions**: `deno task test` runs with `--allow-read --allow-write` only (no `--allow-env`, no `--allow-net`). Put testable logic in pure `src/utils/*.ts` modules and use `import type` for Google SDK types; runtime-importing `@googleapis/tagmanager` or `google-auth-library` in tests fails on env access.
- **Isolated CLI testing**: Use a temporary `GTM_CLI_CONFIG_DIR` when running CLI smoke tests so real user credentials in `~/.config/gtm-cli` are untouched.
- **Exit codes**: `src/main.ts` uses Cliffy `.throwErrors()`. Exit code `2` is reserved exclusively for `NotFoundError`; CLI validation and other errors exit `1`.
- **Read-only guardrails**: Precedence is `--read-only` > `GTM_READ_ONLY` > `config.readOnly`; invalid/empty env or non-boolean config fails closed (`src/utils/read-only.ts`).
- **GitHub CLI**: Pass `-R dac-tech-team-tw/gtm-cli` to `gh` commands.
- **Releasing**: Always release from a clean `main` via `deno task release <patch|minor|major|X.Y.Z>`. Keep `__OAUTH_CLIENT_ID__` and `__OAUTH_CLIENT_SECRET__` placeholders intact in `src/config/constants.ts`; CI injects real values during release builds.
