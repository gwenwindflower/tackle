use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
};
use tempfile::TempDir;

struct Fixture {
    home: TempDir,
    fish: PathBuf,
    tackle: PathBuf,
    remotes: PathBuf,
}

fn write(path: &Path, contents: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, contents).unwrap();
}

fn read(path: impl AsRef<Path>) -> String {
    fs::read_to_string(path.as_ref()).unwrap_or_else(|e| panic!("{}: {e}", path.as_ref().display()))
}

fn success(output: Output) -> String {
    assert!(output.status.success(), "{output:?}");
    String::from_utf8(output.stdout).unwrap()
}

impl Fixture {
    fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        Self {
            tackle: home.path().join(".config/tackle"),
            fish: home.path().join("fish"),
            remotes: home.path().join("remotes"),
            home,
        }
    }

    fn command(&self, program: &str) -> Command {
        let mut command = Command::new(program);
        command
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap())
            .env("HOME", self.home.path())
            .env("TACKLE_FISH_DIR", &self.fish)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_ALLOW_PROTOCOL", "file")
            .env("GIT_CONFIG_COUNT", "1")
            .env(
                "GIT_CONFIG_KEY_0",
                format!("url.file://{}/.insteadOf", self.remotes.display()),
            )
            .env("GIT_CONFIG_VALUE_0", "https://github.com/")
            .current_dir(self.home.path());
        command
    }

    fn commit(&self, repo: &str, files: &[(&str, &str)]) -> String {
        let dir = self.remotes.join(format!("{repo}.git"));
        fs::create_dir_all(&dir).unwrap();
        let git = |args: &[&str]| {
            success(
                self.command("git")
                    .current_dir(&dir)
                    .args(args)
                    .output()
                    .unwrap(),
            )
        };
        if dir.join(".git").exists() {
            git(&["rm", "-qr", "."]);
        } else {
            git(&["init", "-q", "-b", "main"]);
        }
        for (path, contents) in files {
            write(&dir.join(path), contents);
        }
        git(&["add", "."]);
        git(&[
            "-c",
            "user.name=tackle",
            "-c",
            "user.email=tackle@example.test",
            "commit",
            "-qm",
            "fixture",
        ]);
        git(&["rev-parse", "HEAD"]).trim().to_owned()
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command(env!("CARGO_BIN_EXE_tackle"))
            .args(args)
            .output()
            .unwrap()
    }

    fn ok(&self, args: &[&str]) -> String {
        success(self.run(args))
    }

    fn error(&self, args: &[&str]) -> String {
        let output = self.run(args);
        assert!(
            !output.status.success() && !output.stderr.is_empty(),
            "{output:?}"
        );
        String::from_utf8(output.stderr).unwrap()
    }

    fn manifest(&self) -> String {
        read(self.tackle.join("tacklebox.yaml"))
    }
}

#[test]
fn help_version_and_usage_errors() {
    let f = Fixture::new();
    assert!(f.ok(&["--help"]).contains("tackle"));
    assert!(f.ok(&["--version"]).contains(env!("CARGO_PKG_VERSION")));
    assert_eq!(f.run(&["unknown-command"]).status.code(), Some(2));
}

#[test]
fn completions_emit_shell_scripts() {
    let f = Fixture::new();
    for (shell, marker) in [
        ("fish", "complete --keep-order --exclusive --command tackle"),
        ("bash", "complete"),
        ("zsh", "compdef"),
    ] {
        let result = f.run(&["completions", shell]);
        assert_eq!(result.stderr, b"");
        assert!(success(result).contains(marker));
    }
    assert!(f.ok(&["completions"]).contains("completions"));
    f.error(&["completions", "powershell"]);
}

#[test]
fn empty_state_rejects_unknown_targets_without_creating_files() {
    let f = Fixture::new();
    for alias in ["list", "ls"] {
        assert!(f.ok(&[alias]).to_lowercase().contains("no plugins"));
    }
    f.ok(&["sync"]);
    for command in ["sync", "remove"] {
        assert!(f.error(&[command, "foo/bar"]).contains("not in manifest"));
    }
    assert!(!f.tackle.join("tacklebox.yaml").exists());
}

#[test]
fn default_plugin_directories_follow_xdg_or_home() {
    for use_xdg in [true, false] {
        let f = Fixture::new();
        f.commit("foo/bar", &[("functions/x.fish", "installed")]);
        let mut add = f.command(env!("CARGO_BIN_EXE_tackle"));
        add.env_remove("TACKLE_FISH_DIR");
        let base = if use_xdg {
            let dir = f.home.path().join("xdg");
            add.env("XDG_CONFIG_HOME", &dir);
            dir
        } else {
            f.home.path().join(".config")
        };
        success(add.args(["add", "foo/bar"]).output().unwrap());
        assert_eq!(read(base.join("fish/functions/x.fish")), "installed");
        assert!(read(base.join("tackle/tacklebox.yaml")).contains("foo/bar"));
        assert!(!base.join("fish/tacklebox.yaml").exists());
    }
}

#[test]
fn add_records_only_conventional_plugin_files_and_the_cloned_revision() {
    let f = Fixture::new();
    let files = [
        ("completions/x.fish", "complete -c x"),
        ("conf.d/x.fish", "set -g x 42"),
        ("functions/x.fish", "function x\nend"),
        ("themes/x.theme", "fish_color_normal normal"),
        ("themes/x.fish", "ignored"),
        ("functions/nested/x.fish", "ignored"),
        ("README.md", "ignored"),
    ];
    let sha = f.commit("foo/bar", &files);
    f.ok(&["add", "foo/bar"]);
    let manifest: serde_yaml_ng::Value = serde_yaml_ng::from_str(&f.manifest()).unwrap();
    let plugins = manifest["plugins"].as_sequence().unwrap();
    assert_eq!(plugins.len(), 1);
    assert_eq!(plugins[0]["repo"], "foo/bar");
    assert_eq!(plugins[0]["sha"], sha.as_str());
    let paths = plugins[0]["files"].as_sequence().unwrap();
    assert_eq!(paths.len(), 4);
    for (index, (path, contents)) in files.iter().enumerate() {
        if index < 4 {
            assert_eq!(read(f.fish.join(path)), *contents);
            assert_eq!(paths[index], *path);
        } else {
            assert!(!f.fish.join(path).exists());
        }
    }
    let list = f.ok(&["ls"]);
    assert!(list.contains("foo/bar") && list.contains(&sha[..7]));
}

#[test]
fn rejected_adds_preserve_the_installed_plugin() {
    let f = Fixture::new();
    assert!(f.error(&["add", "invalid"]).to_lowercase().contains("repo"));
    f.commit("foo/bar", &[("functions/x.fish", "first")]);
    f.ok(&["add", "foo/bar"]);
    let before = f.manifest();
    assert!(f.error(&["add", "foo/bar"]).contains("already installed"));
    f.commit("foo/other", &[("functions/x.fish", "second")]);
    assert!(f.error(&["add", "foo/other"]).contains("foo/bar"));
    f.commit("foo/empty", &[("README.md", "ignored")]);
    f.error(&["add", "foo/empty"]);
    assert_eq!(f.manifest(), before);
    assert_eq!(read(f.fish.join("functions/x.fish")), "first");
}

#[test]
fn mapped_directories_apply_to_every_mutation_and_preserve_live_files() {
    let f = Fixture::new();
    let conf = f.home.path().join("dotfiles/exact_conf.d");
    let functions = f.fish.join("exact_functions");
    write(
        &f.tackle.join("tackle.yaml"),
        &format!(
            "directories:\n  conf.d: {}\n  functions: exact_functions\n",
            conf.display()
        ),
    );
    let live = f.fish.join("conf.d/x.fish");
    write(&live, "live");
    f.commit(
        "foo/bar",
        &[
            ("conf.d/x.fish", "first"),
            ("functions/stale.fish", "stale"),
            ("themes/x.theme", "fallback"),
        ],
    );
    f.ok(&["add", "foo/bar"]);
    let mapped = conf.join("x.fish");
    assert_eq!(read(&live), "live");
    assert_eq!(read(&mapped), "first");
    assert_eq!(read(functions.join("stale.fish")), "stale");
    assert_eq!(read(f.fish.join("themes/x.theme")), "fallback");
    let before = f.manifest();
    assert!(before.contains("conf.d/x.fish") && !before.contains("exact_"));

    write(&mapped, "local edit");
    assert!(f.ok(&["sync", "foo/bar"]).contains("up to date"));
    assert_eq!(read(&mapped), "local edit");
    assert_eq!(f.manifest(), before);
    f.ok(&["sync", "--force", "foo/bar"]);
    assert_eq!(read(&mapped), "first");

    let sha = f.commit(
        "foo/bar",
        &[
            ("conf.d/x.fish", "second"),
            ("functions/added.fish", "added"),
        ],
    );
    f.ok(&["update", "foo/bar"]);
    assert!(f.manifest().contains(&sha));
    assert_eq!(read(&mapped), "second");
    assert_eq!(read(functions.join("added.fish")), "added");
    assert!(!functions.join("stale.fish").exists());
    assert!(!f.fish.join("themes/x.theme").exists());

    fs::remove_file(functions.join("added.fish")).unwrap();
    f.ok(&["rm", "foo/bar"]);
    assert!(!mapped.exists());
    assert!(!f.manifest().contains("foo/bar"));
    assert_eq!(read(live), "live");
}

#[test]
fn sync_reports_unavailable_repo_and_persists_other_updates() {
    let f = Fixture::new();
    let bad_sha = f.commit("foo/bad", &[("functions/bad.fish", "first")]);
    f.commit("foo/good", &[("functions/good.fish", "first")]);
    f.ok(&["add", "foo/bad"]);
    f.ok(&["add", "foo/good"]);
    fs::remove_dir_all(f.remotes.join("foo/bad.git")).unwrap();
    let good_sha = f.commit("foo/good", &[("functions/good.fish", "second")]);

    let output = f.run(&["sync"]);
    assert!(!output.status.success());
    assert!(
        String::from_utf8(output.stderr)
            .unwrap()
            .contains("foo/bad")
    );
    let summary = String::from_utf8(output.stdout).unwrap();
    assert!(
        summary.contains("1 updated") && summary.contains("1 failed"),
        "{summary}"
    );
    let manifest = f.manifest();
    assert!(manifest.contains(&bad_sha) && manifest.contains(&good_sha));
    assert_eq!(read(f.fish.join("functions/good.fish")), "second");
    assert_eq!(read(f.fish.join("functions/bad.fish")), "first");
}

#[test]
fn invalid_manifest_preserves_files_inside_and_outside_fish() {
    let f = Fixture::new();
    let outside = f.home.path().join("outside.fish");
    let inside = f.fish.join("functions/x.fish");
    write(&outside, "outside");
    write(&inside, "inside");
    for plugins in [
        "not-a-list".to_owned(),
        format!(
            "\n  - repo: foo/bar\n    sha: {}\n    files: [functions/x.fish, ../outside.fish]",
            "d".repeat(40)
        ),
    ] {
        let yaml = format!("updated: '2026-01-01T00:00:00Z'\nplugins: {plugins}\n");
        write(&f.tackle.join("tacklebox.yaml"), &yaml);
        assert!(f.error(&["remove", "foo/bar"]).contains("plugins"));
        assert_eq!(f.manifest(), yaml);
        assert_eq!(read(&outside), "outside");
        assert_eq!(read(&inside), "inside");
    }
}

#[test]
fn completion_suggests_only_installed_repositories_matching_the_prefix() {
    let f = Fixture::new();
    f.commit("foo/bar", &[("functions/a.fish", "a")]);
    f.ok(&["add", "foo/bar"]);
    for shell in ["bash", "zsh", "fish"] {
        for (cmd, prefix, expected) in [
            ("rm", "foo", true),
            ("sync", "foo", true),
            ("remove", "other", false),
            ("add", "foo", false),
        ] {
            let candidates = success(
                f.command(env!("CARGO_BIN_EXE_tackle"))
                    .env("TACKLE_COMPLETE", shell)
                    .env("_CLAP_COMPLETE_INDEX", "2")
                    .args(["--", "tackle", cmd, prefix])
                    .output()
                    .unwrap(),
            );
            assert_eq!(
                candidates.contains("foo/bar"),
                expected,
                "{shell} {cmd} {prefix} {candidates}"
            );
        }
    }
}

#[test]
fn failed_mapped_update_restores_stale_and_replaced_files() {
    let f = Fixture::new();
    write(
        &f.tackle.join("tackle.yaml"),
        "directories: {functions: ~/source/functions, conf.d: ~/source/config}",
    );
    f.commit(
        "foo/bar",
        &[
            ("functions/stale.fish", "stale"),
            ("conf.d/init.fish", "before"),
        ],
    );
    f.ok(&["add", "foo/bar"]);
    let before = f.manifest();
    let source = f.home.path().join("source");
    let blocked = source.join("functions/blocked.fish");
    fs::create_dir(&blocked).unwrap();
    f.commit(
        "foo/bar",
        &[
            ("functions/blocked.fish", "blocked"),
            ("conf.d/init.fish", "after"),
        ],
    );
    assert!(f.error(&["sync"]).contains("blocked.fish"));
    assert_eq!(read(source.join("config/init.fish")), "before");
    assert_eq!(read(source.join("functions/stale.fish")), "stale");
    assert!(blocked.is_dir());
    assert_eq!(f.manifest(), before);
}

#[test]
fn tackle_config_follows_xdg_independently_of_the_fish_override() {
    for (xdg, base) in [("xdg", "xdg"), ("", ".config"), ("relative", ".config")] {
        let f = Fixture::new();
        let config_home = f.home.path().join(base);
        write(
            &config_home.join("tackle/tackle.yaml"),
            "directories: {functions: ~/dotfiles/functions}",
        );
        f.commit(
            "foo/bar",
            &[("functions/x.fish", "mapped"), ("conf.d/y.fish", "default")],
        );
        let mut add = f.command(env!("CARGO_BIN_EXE_tackle"));
        if xdg == "xdg" {
            add.env("XDG_CONFIG_HOME", &config_home);
        } else {
            add.env("XDG_CONFIG_HOME", xdg);
        }
        success(add.args(["add", "foo/bar"]).output().unwrap());
        assert_eq!(
            read(f.home.path().join("dotfiles/functions/x.fish")),
            "mapped"
        );
        assert_eq!(read(f.fish.join("conf.d/y.fish")), "default");
        assert!(!f.fish.join("functions/x.fish").exists());
    }
}
