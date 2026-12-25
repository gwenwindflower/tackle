use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    env, fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

pub const KINDS: [(&str, &str); 4] = [
    ("completions", ".fish"),
    ("conf.d", ".fish"),
    ("functions", ".fish"),
    ("themes", ".theme"),
];

pub fn config_home() -> Result<PathBuf> {
    if let Some(path) = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return Ok(path);
    }
    let home = env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .context("Set HOME or XDG_CONFIG_HOME to locate tackle configuration")?;
    Ok(PathBuf::from(home).join(".config"))
}

pub fn fish_dir(config_home: &Path) -> PathBuf {
    env::var_os("TACKLE_FISH_DIR")
        .filter(|p| !p.is_empty())
        .map_or_else(|| config_home.join("fish"), PathBuf::from)
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Config {
    directories: serde_yaml_ng::Mapping,
}

pub struct Directories(BTreeMap<&'static str, PathBuf>);

fn destination(fish: &Path, path: &Path) -> Result<PathBuf> {
    ensure!(!path.as_os_str().is_empty(), "empty directory");
    let absolute = if let Ok(rest) = path.strip_prefix("~") {
        PathBuf::from(
            env::var_os("HOME")
                .filter(|h| !h.is_empty())
                .context("HOME is required for ~/ paths")?,
        )
        .join(rest)
    } else {
        fish.join(path)
    };
    let mut resolved = PathBuf::new();
    for part in std::path::absolute(absolute)?.components() {
        if part == std::path::Component::ParentDir {
            resolved.pop();
            continue;
        }
        resolved.push(part);
        match fs::symlink_metadata(&resolved) {
            Ok(meta) if meta.is_symlink() => resolved = fs::canonicalize(&resolved)?,
            Ok(meta) => ensure!(meta.is_dir(), "{} is not a directory", resolved.display()),
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(resolved)
}

impl Directories {
    pub fn load(fish: &Path, tackle: &Path) -> Result<Self> {
        let path = tackle.join("tackle.yaml");
        Self::read(fish, &path).with_context(|| format!("Invalid configuration {}", path.display()))
    }

    fn read(fish: &Path, path: &Path) -> Result<Self> {
        let mut config: Config = match fs::read(path) {
            Ok(bytes) => serde_yaml_ng::from_slice(&bytes)?,
            Err(e) if e.kind() == ErrorKind::NotFound && !path.is_symlink() => Config::default(),
            Err(e) => return Err(e.into()),
        };
        let mut paths = BTreeMap::new();
        for (kind, _) in KINDS {
            let value = config.directories.remove(kind);
            let path = match &value {
                Some(v) => v
                    .as_str()
                    .with_context(|| format!("{kind} must be a path string"))?,
                None => kind,
            };
            let dir =
                destination(fish, Path::new(path)).with_context(|| format!("{kind} ({path})"))?;
            for (other, existing) in &paths {
                ensure!(
                    &dir != existing,
                    "{kind} and {other} both map to {}",
                    dir.display()
                );
            }
            paths.insert(kind, dir);
        }
        if let Some(key) = config.directories.keys().next() {
            bail!("unknown fish directory {key:?}");
        }
        Ok(Self(paths))
    }

    pub fn resolve(&self, file: &str) -> Result<PathBuf> {
        let (kind, name) = managed_path(file)?;
        Ok(self.0[kind].join(name))
    }
}

pub fn managed_path(file: &str) -> Result<(&str, &str)> {
    let (kind, name) = file
        .split_once('/')
        .context("expected directory/filename")?;
    let (_, ext) = KINDS
        .into_iter()
        .find(|(key, _)| *key == kind)
        .with_context(|| format!("{file:?} must start with a supported plugin directory"))?;
    ensure!(
        !name.contains(['/', '\\', '\0']),
        "expected a file directly inside {kind}"
    );
    ensure!(name.ends_with(ext), "files in {kind} must end with {ext}");
    Ok((kind, name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn maps_only_logical_fish_paths() -> Result<()> {
        let root = tempfile::tempdir()?;
        let canonical = root.path().canonicalize()?;
        let fish = canonical.as_path();
        let default = Directories::load(fish, fish)?;
        assert!(default.resolve("exact_functions/abc.fish").is_err());
        fs::write(
            fish.join("tackle.yaml"),
            "directories:\n  functions: repo/exact_functions\n  conf.d: repo/exact_conf.d\n",
        )?;
        let dirs = Directories::load(fish, fish)?;
        assert_eq!(
            dirs.resolve("functions/abc.fish")?,
            fish.join("repo/exact_functions/abc.fish")
        );
        assert!(dirs.resolve("exact_functions/abc.fish").is_err());
        assert_eq!(dirs.resolve("themes/a.theme")?, fish.join("themes/a.theme"));
        for bad in [
            "functions/../abc.fish",
            "conf.d/abc.theme",
            "themes/x.fish",
            "/functions/a.fish",
            "functions/a\\b.fish",
            "exact_themes/x.theme",
        ] {
            assert!(dirs.resolve(bad).is_err(), "{bad}");
        }
        Ok(())
    }

    #[test]
    fn invalid_or_overlapping_mappings_fail_before_writes() -> Result<()> {
        let root = tempfile::tempdir()?;
        for config in [
            "directory: {}",
            "directories: {function: xyz}",
            "directories: {themes: ''}",
            "directories: {functions: foo, functions: bar}",
            "directories: {conf.d: null}",
            "directories: {functions: false}",
            "directories: {functions: completions}",
            "directories: {functions: one, conf.d: ./one}",
        ] {
            fs::write(root.path().join("tackle.yaml"), config)?;
            assert!(
                Directories::load(root.path(), root.path()).is_err(),
                "{config}"
            );
        }
        Ok(())
    }
}
