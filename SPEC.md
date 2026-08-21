# tackle

## Goals

tackle is a small, stateless fish plugin manager whose manifest is the source of truth. Plugin
operations must be predictable, idempotent, and safe against malformed state or interrupted writes.
The CLI should remain easy to install as a portable binary and straightforward to develop through
one documented task surface. It manages GitHub-hosted fish plugins that follow fish's conventional
plugin directories; dependency solving, arbitrary plugin build systems, and preservation of local
edits are outside its scope.

## Domain specs

- @specs/pm-reconciliation.md
- @specs/dev-testing.md
- @specs/dev-release.md

## Backlog

- Support repositories hosted outside GitHub if the source contract can stay simple.
- Offer a read-only command that previews reconciliation without changing the fish directory.
