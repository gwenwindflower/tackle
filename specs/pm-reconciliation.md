# Plugin reconciliation

## Goals

The manifest records the repository revision and installed files for every plugin. Each command
calculates a desired state, rejects unsafe or ambiguous input, and either applies that state
completely or preserves the state that existed before the command. Plugins may contain fish
functions, completions, configuration fragments, and themes in their conventional top-level
directories.

## Requirements

- **pm-R001** — If the manifest is malformed or contains an invalid repository, revision, or file
  list, every command fails with an error that identifies the invalid field without changing managed
  files or the manifest.
- **pm-R002** — Every manifest file path must name a supported file directly inside `functions`,
  `completions`, `conf.d`, or `themes` and resolve inside the configured fish directory.
- **pm-R003** — Manifest updates replace the prior manifest atomically so interruption cannot expose
  a partially written YAML document.
- **pm-R004** — If an add, remove, or per-plugin sync operation cannot apply every planned file and
  manifest change, it restores the files and manifest content that existed before that operation.
- **pm-R005** — Repeating a successful add, remove, or sync operation converges without creating
  duplicate ownership or unnecessary file changes.
- **pm-R006** — A multi-plugin sync preserves every successful plugin update, reports each failed
  plugin precisely, and exits unsuccessfully if any target fails.
- **pm-R007** — If a targeted sync names an uninstalled repository, it writes an actionable error to
  stderr and exits unsuccessfully.
