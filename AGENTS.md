# tackle agent guidance

- Keep tests offline and isolated from live fish and dotfiles directories. The CLI fixtures in `tests/cli.rs` restrict Git to local repositories.
- Keep ownership in logical fish paths. Validate manifest entries before conflict checks and resolve destinations through `Directories` for both writes and deletions.
- Apply changes per plugin through `transaction::apply`. Keep temporary files beside each destination so rollback works across filesystems. Publish the manifest last.
- Run `mise run check` before committing. The Rust version comes from `Cargo.toml`.
