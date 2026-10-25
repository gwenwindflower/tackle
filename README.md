# tackle

A small, idempotent fish plugin manager. tackle installs conventional fish plugin files directly
into your fish configuration and records their repository revision and ownership in
`tacklebox.yaml`.

## Install

tackle supports macOS and Linux on arm64 and x86_64.

```bash
brew install supermodellabs/tap/tackle
```

Checksummed standalone archives are also attached to each
[GitHub release](https://github.com/gwenwindflower/tackle/releases). Extract the archive for your
platform and place `tackle` somewhere on `PATH`.

tackle shells out to `git` for GitHub access. Install Git before adding or syncing plugins.

## Use

```bash
tackle add patrickf1/fzf.fish
tackle list
tackle sync
tackle sync patrickf1/fzf.fish
tackle remove patrickf1/fzf.fish
```

`sync --force` downloads the recorded revision again even when the remote SHA is unchanged. This is
useful for restoring locally edited or missing plugin files.

Generate shell completions with `tackle completions bash`, `tackle completions fish`, or
`tackle completions zsh`. For fish:

```bash
tackle completions fish > ~/.config/fish/completions/tackle.fish
```

## How state works

The manifest at `<fish-dir>/tacklebox.yaml` is the source of truth. By default, the fish directory
is `$XDG_CONFIG_HOME/fish` when `XDG_CONFIG_HOME` is set and `$HOME/.config/fish` otherwise.
`TACKLE_FISH_DIR` overrides both.

Each manifest entry records a GitHub repository, its 40-character HEAD SHA, and the files it owns:

```yaml
updated: 2026-08-21T12:00:00.000Z
plugins:
  - repo: patrickf1/fzf.fish
    sha: 0123456789abcdef0123456789abcdef01234567
    files:
      - conf.d/fzf.fish
      - functions/fzf_configure_bindings.fish
```

tackle accepts `.fish` files directly inside `functions`, `completions`, and `conf.d`, plus `.theme`
files directly inside `themes`. It refuses cross-plugin ownership conflicts and unsafe manifest
paths. Each plugin operation applies its files and manifest together; if application fails, tackle
restores the prior state.

Installed files are derived state. Local edits are overwritten by `sync`, and `remove` deletes every
file recorded for that plugin. If your fish directory is managed by chezmoi or another dotfile tool,
fold tackle's results back into that tool's source after each operation.

## Develop

[mise](https://mise.jdx.dev) owns the project toolchain and task surface; Deno owns TypeScript
imports and dependency locking.

Deno stays active in `mise.toml` because it builds and runs the checkout's CLI. Development tools
use your existing `PATH`; uncomment their entries for missing tools or a project-local version
before running `mise install`. Keep development opt-ins local to your checkout. CI selects
`mise.ci.toml` with `MISE_ENV=ci`; keep its tool list and versions aligned with the commented
entries.

```bash
mise trust
mise install
mise tasks
mise run check
mise run cli -- list
```

Tests stay offline. Integration cases create isolated fish directories and local Git repositories,
then exercise the same CLI process users run.

Maintainers can inspect the complete release without changing local or remote state with
`mise run release:rehearse`. `mise run release` performs the version bump, checks, signed release
commit, confirmed push, and confirmed GitHub release. Publishing requires
`HOMEBREW_TAP_GITHUB_TOKEN` with write access to `supermodellabs/homebrew-tap`.

## Uninstall

Remove any managed plugins you no longer want before uninstalling tackle; uninstalling the
executable does not alter fish configuration.

```bash
tackle remove <owner/repository>
brew uninstall tackle
```

## License

[MIT](LICENSE) © Gwyneth Windflower
