# tackle — Fish Plugin Manager

A stateless, idempotent CLI for managing fish plugins. Reads a YAML manifest at `<fish_dir>/tacklebox.yaml`, writes plugin files straight into `<fish_dir>/{functions,completions,conf.d,themes}/`.

## Quick Start

### Development Workflow

Deno tasks run commands against live source. Once a change is good, install globally with `deno task install`.

```bash
# Run any command against current source
deno task cli <command> [args]

# Examples
deno task cli list
deno task cli add patrickf1/fzf.fish
deno task cli sync --force
deno task cli --help

# Type-check the code
deno task check

# Run tests
deno task test            # unit + integration
deno task test:unit       # pure-helper unit tests only
deno task test:integration # CLI integration tests only

# Install compiled command to ~/.deno/bin/tackle
deno task install
# Now use anywhere
tackle list
tackle add jorgebucaran/autopair.fish
```

## Fish dir resolution

tackle resolves the fish config dir in this order:

1. `TACKLE_FISH_DIR` env var (if set — used by integration tests to stay isolated)
2. `$XDG_CONFIG_HOME/fish` (if `XDG_CONFIG_HOME` is set)
3. `$HOME/.config/fish` (default)

The manifest lives at `<fish_dir>/tacklebox.yaml` and is the source of truth — file presence on disk does not matter; the manifest does. Local changes will be overwritten, if that's an issue, either consider copying the files you want from the plugin rather than using whichever repo as an external plugin, or look at a heavier-weight plugin manager that will take diffs into account.

## Available Commands

| Command                | Description                                                           |
| ---------------------- | --------------------------------------------------------------------- |
| `list`                 | List installed plugins (alias: `ls`)                                  |
| `add <user>/<repo>`    | Install a plugin from GitHub                                          |
| `remove <user>/<repo>` | Uninstall a plugin (alias: `rm`)                                      |
| `sync [<user>/<repo>]` | Update plugins to latest HEAD; all if no repo given (alias: `update`) |
| `sync --force`         | Re-download even if SHA is unchanged                                  |
| `completions <shell>`  | Generate shell completions (bash / fish / zsh)                        |

## Command Details

### add

Clone a plugin, collect its fish files, and write them into your fish config dir:

```bash
tackle add patrickf1/fzf.fish
```

Conflict detection compares the new plugin's files against every other installed plugin's tracked files — if two plugins ship the same file path under `{functions,completions,conf.d,themes}`, `add` refuses rather than silently overwriting.

### remove

Drop a plugin from the manifest and delete the files it tracked:

```bash
tackle remove jorgebucaran/autopair.fish
```

Files missing on disk are tolerated (manifest is the source of truth).

### sync

Reconcile installed plugins against the latest HEAD of each repo:

```bash
tackle sync                    # all plugins
tackle sync patrickf1/fzf.fish # one plugin
tackle sync --force            # re-download every plugin even if SHA unchanged
```

For each plugin, `sync`:

1. `git ls-remote` to check HEAD SHA
2. Skips if SHA matches and `--force` is not set
3. Otherwise shallow-clones, collects new files, detects conflicts
4. Removes stale tracked files no longer present in the new revision
5. Installs the new files and updates the manifest

## Testing

```bash
deno task test
```

- **Unit tests** (`tackle_test.ts`) — pure helpers (`isValidRepo`, `shortSha`, `findConflicts`).
- **Integration tests** (`test-tackle.ts`) — spawn the CLI in a subprocess against a temp fish dir
via `TACKLE_FISH_DIR`. Network-dependent paths (real `add` / `sync` against GitHub) are intentionally skipped so the suite stays offline-safe.

## Architecture

Built with:

- **Deno** — secure-by-default, TypeScript-native runtime
- **Deno Standard Library** — YAML, path, fs primitives
- **Cliffy** — Deno CLI framework with rich help text and shell completion generation

Key properties:

- Stateless: manifest is the source of truth, files on disk are derived
- Idempotent: re-running `add` or `sync` converges
- Permission-scoped: `--allow-read --allow-write --allow-env=HOME,XDG_CONFIG_HOME,TACKLE_FISH_DIR --allow-run=git` (no `--allow-net` —
git handles its own network)
