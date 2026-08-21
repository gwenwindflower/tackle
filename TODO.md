# Active work

## Phase 1: Safe public foundation 🌀

**Requirements**: pm-R001, pm-R002, pm-R003, pm-R004, pm-R005, pm-R006, pm-R007, dev-R001, dev-R002,
dev-R003, dev-R004, dev-R005, dev-R006, dev-R007, dev-R008, dev-R009, dev-R010, dev-R011, dev-R012

### Manifest safety

- [x] Parse and validate manifest fields with actionable errors
- [x] Reject every managed path that escapes the supported fish plugin layout
- [x] Replace manifest contents atomically

### Transactional reconciliation

- [x] Calculate file changes before mutating the fish directory
- [x] Apply each plugin operation through a rollback-capable transaction
- [x] Report targeted and partial sync failures with accurate output and exit status

### Lifecycle test harness

- [ ] Isolate every integration test fixture and cleanup boundary
- [ ] Exercise add and sync against local Git repositories
- [ ] Inject application failures and prove prior state is restored

### Development and CI surface

- [ ] Pin project tools and expose described mise tasks
- [ ] Make the local check task the authority for CI validation
- [ ] Run secure checks and cross-platform tests in GitHub Actions

### Public release surface

- [ ] Document installation, behavior, development, and removal in a public README
- [ ] Add the project license and centralize version metadata
- [ ] Compile and package every supported release target with checksums
- [ ] Add rehearsable GitHub release and Homebrew publishing workflows
