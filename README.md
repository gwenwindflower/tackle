# tackle

tackle installs fish plugins from GitHub. One binary and Git are enough. Each plugin owns a list of files in `tacklebox.yaml`. You can install straight into fish or point individual directories at a dotfiles repository.

## Build and run

From a checkout with stable Rust and Git on your PATH, run the following commands.

```sh
cargo build --release --locked
./target/release/tackle --help
```

Copy `target/release/tackle` onto your PATH or run `cargo +stable install --path . --locked`.

```sh
tackle add patrickf1/fzf.fish
tackle list
tackle sync
tackle sync patrickf1/fzf.fish
tackle remove patrickf1/fzf.fish
```

`ls`, `update`, and `rm` are aliases for `list`, `sync`, and `remove`. Generate completions with `tackle completions fish`, `tackle completions bash`, or `tackle completions zsh`. For fish, save the script in your completions directory.

```fish
mkdir -p ~/.config/fish/completions
tackle completions fish > ~/.config/fish/completions/tackle.fish
```

Only install plugins you trust. Fish runs configuration fragments when a session starts.

## Map plugin directories

tackle keeps both YAML files in `~/.config/tackle/` on macOS and Linux. If `XDG_CONFIG_HOME` is an absolute path, tackle uses `$XDG_CONFIG_HOME/tackle/` instead.

- Create `tackle.yaml` to override plugin destinations globally.
- tackle writes `tacklebox.yaml` to track installed plugins, their revisions and file ownership.

Plugin files go in `$XDG_CONFIG_HOME/fish/` or `~/.config/fish/` by default. Set `TACKLE_FISH_DIR` to override that base directory. Omitted mappings use the standard subdirectories there. Relative mappings resolve from the fish base directory. Absolute paths and `~/` work too.

```yaml
directories:
  conf.d: ~/dotfiles/fish/conf.d
  functions: ~/dotfiles/fish/functions
  completions: ~/dotfiles/fish/completions
  themes: ~/dotfiles/fish/themes
```

With this configuration, adding a plugin containing `functions/jump.fish` writes `~/dotfiles/fish/functions/jump.fish`. The manifest records `functions/jump.fish`. Every install, update, stale file cleanup and removal uses the current mapping. Each directory needs its own destination.

**Changing a mapping doesn't move existing files.** Check the destination for files you want to keep before running `tackle sync --force` to populate it. The command downloads the latest HEAD and can overwrite local files. Copies at the former destination remain until you clean them up.

### Using chezmoi

To install into the chezmoi source tree, set `TACKLE_FISH_DIR` to the fish source directory, for example `~/.local/share/chezmoi/private_dot_config/fish`. Put the following mappings in `~/.config/tackle/tackle.yaml`.

```yaml
directories:
  conf.d: exact_conf.d
  completions: exact_completions
  functions: exact_functions
```

To redirect only selected directories, leave `TACKLE_FISH_DIR` unset and use [the example configuration](examples/tackle.yaml). The manifest always records standard fish paths like `functions/jump.fish`. Review the dotfiles diff and deploy through your dotfiles workflow before starting a new fish session.

## How sync works

tackle installs regular `.fish` files directly inside `functions`, `completions` and `conf.d`, and `.theme` files directly inside `themes`. It skips nested files and plugin symlinks. It rejects unsafe paths, conflicting ownership and symlinks at individual file destinations.

`tacklebox.yaml` records the last write time, the checked-out Git revision and the files each plugin owns.

```yaml
updated: '2026-08-21T12:00:00.000Z'
plugins:
  - repo: patrickf1/fzf.fish
    sha: 0123456789abcdef0123456789abcdef01234567
    files:
      - conf.d/fzf.fish
      - functions/fzf_configure_bindings.fish
```

- `sync` skips unchanged revisions. When HEAD changes, tackle replaces plugin files and removes files the plugin dropped. Use `sync --force` to restore missing or edited files even at the same revision.
- If a plugin update fails, tackle rolls back its file changes and reports the failure. A full sync continues with the other plugins and exits unsuccessfully if any failed.
- `remove` deletes tracked files, including local edits, and tolerates missing files. Uninstalling the binary alone leaves plugins installed.

## Develop

`mise run check` runs rustfmt, Clippy and the tests. Integration tests run the binary with temporary fish directories and local Git repositories. Use `mise run cli -- list` to run from the checkout and `mise run build` for an optimized binary.

## Release

Run `mise run release:rehearse` on a clean, pushed `main` to check the next tag and preview the notes. Run `mise run release` to bump the Cargo version, run checks and sign the release commit. The task asks for confirmation before pushing and again before publishing the GitHub release.

GitHub Actions builds native archives and SHA-256 checksums for macOS and Linux on ARM64 and x86-64. Use `mise run release:verify` to inspect the run and its assets.

To publish a Homebrew formula, set the repository variable `HOMEBREW_TAP=true` and provide the Actions secret `HOMEBREW_TAP_TOKEN` with contents write access to `supermodellabs/homebrew-tap`.

## License

[MIT](LICENSE) © Gwyneth Windflower
