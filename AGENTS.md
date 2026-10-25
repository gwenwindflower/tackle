# tackle agent guidance

tackle is a Deno and Cliffy CLI that installs conventional fish plugin files from GitHub. Keep it
small, stateless, and safe around the user's live fish configuration.

## Authority

- `SPEC.md` and `specs/` define required behavior; `TODO.md` holds the active Phase.
- `README.md` documents user and contributor workflows.
- `mise tasks` is the command surface. Prefer its tasks over their underlying commands and run
  `mise run check` before committing material changes.
- Keep only build or run dependencies active in `mise.toml`; development tools stay commented for local opt-in. CI selects `mise.ci.toml` with `MISE_ENV=ci`; keep its development tools and versions aligned.

## Architecture

- `tackle.ts` wires CLI commands to Git and reconciliation behavior.
- `lib/manifest.ts` validates and atomically persists `tacklebox.yaml`.
- `lib/transaction.ts` applies one plugin's files and manifest with rollback.
- `test-tackle.ts` exercises the CLI against isolated fish directories and local Git repositories.
- `mise-tasks/` contains version, workflow-audit, compile, and release logic that must also run
  standalone.

## Invariants

- Treat the manifest as the source of truth and installed files as derived state.
- Validate every manifest path before resolving it; managed paths stay directly inside the supported
  plugin directories.
- Route every add, remove, and per-plugin sync mutation through the file transaction. A failure must
  preserve the prior files and manifest.
- Keep tests offline and isolated from the user's fish directory. Use local Git fixtures for clone and
  sync behavior.
- Follow red-green TDD for behavior changes.
- Keep Deno permissions explicit in development, test, install, and compile commands.
- Centralize the project version in `deno.json`; `mise run version:check` guards its consumers.
- Keep release writes behind the existing mise confirmation gates and never bypass signing.
