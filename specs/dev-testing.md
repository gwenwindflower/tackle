# Development and testing

## Goals

The local task surface and CI run the same checks with pinned tools. Tests prove behavior through
isolated repositories and fish directories without reaching GitHub or the user's configuration.

## Requirements

- **dev-R001** — Every integration test owns its temporary state and removes it even when its
  assertion fails.
- **dev-R002** — Offline integration tests exercise successful add, unchanged sync, forced sync,
  stale-file removal, and ownership conflicts through local Git fixtures.
- **dev-R003** — Failure-path tests prove malformed manifests, unsafe paths, interrupted file
  application, and manifest-write failures leave prior state intact.
- **dev-R004** — mise pins Deno and workflow-audit tools and exposes described tasks as the
  contributor and CI command surface.
- **dev-R005** — One local check task verifies formatting, linting, type checking, version
  consistency, and every test suite.
- **dev-R006** — CI runs the project checks on Linux and the test suite on supported Linux and macOS
  runners with least-privilege permissions and pinned actions.
