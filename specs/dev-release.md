# Documentation and releases

## Goals

Users can understand, install, and verify tackle without development context. Releases provide
checksummed native executables for supported macOS and Linux architectures and make the same
artifacts available through the Supermodel Labs Homebrew tap.

## Requirements

- **dev-R007** — The repository presents user installation, command behavior, manifest ownership,
  local-development, and uninstall guidance in `README.md` and declares its license in `LICENSE`.
- **dev-R008** — The project version has one source of truth used by CLI output, validation tasks,
  and release artifact names.
- **dev-R009** — Release builds produce executable artifacts for macOS arm64, macOS x86_64, Linux
  arm64, and Linux x86_64 with a checksum for every archive.
- **dev-R010** — Publishing a GitHub release builds its tagged commit, attaches its artifacts, and
  updates `supermodellabs/homebrew-tap` through an explicitly required repository secret.
- **dev-R011** — Release tooling provides a read-only rehearsal and keeps every remote write behind
  an explicit confirmation gate.
- **dev-R012** — GitHub workflows use fixed runner images, least-privilege permissions, immutable
  third-party action references, and automated workflow audits.
