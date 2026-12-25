use std::{collections::HashMap, fs, io::ErrorKind, path::Path};

use anyhow::{Context, Result, bail, ensure};
use jiff::Timestamp;
use serde::{Deserialize, Deserializer, Serialize};

use crate::directories::managed_path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub updated: String,
    #[serde(deserialize_with = "plugin_list")]
    pub plugins: Vec<Plugin>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Plugin {
    pub repo: String,
    pub sha: String,
    #[serde(deserialize_with = "file_list")]
    pub files: Vec<String>,
}

fn plugin_list<'de, D: Deserializer<'de>>(de: D) -> Result<Vec<Plugin>, D::Error> {
    Option::deserialize(de)?.ok_or_else(|| serde::de::Error::custom("plugins must be a list"))
}

fn file_list<'de, D: Deserializer<'de>>(de: D) -> Result<Vec<String>, D::Error> {
    Option::deserialize(de)?.ok_or_else(|| serde::de::Error::custom("files must be a list"))
}

pub fn validate_repo(repo: &str) -> Result<()> {
    let valid = |part: &str| {
        !matches!(part, "" | "." | "..")
            && part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
    };
    ensure!(
        repo.split_once('/')
            .is_some_and(|(owner, name)| valid(owner) && valid(name)),
        "Invalid repo {repo:?}, expected <owner>/<repository>"
    );
    Ok(())
}

pub fn valid_sha(sha: &str) -> bool {
    sha.len() == 40
        && sha
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

impl Manifest {
    pub fn load(path: &Path) -> Result<Self> {
        let text = match fs::read_to_string(path) {
            Ok(text) => text,
            Err(err) if err.kind() == ErrorKind::NotFound => {
                return Ok(Self {
                    updated: Timestamp::UNIX_EPOCH.to_string(),
                    plugins: vec![],
                });
            }
            Err(err) => return Err(err).with_context(|| format!("Cannot read {}", path.display())),
        };
        Self::parse(&text).with_context(|| format!("Invalid manifest {}", path.display()))
    }

    fn parse(text: &str) -> Result<Self> {
        let mut manifest: Self = serde_yaml_ng::from_str(text)?;
        manifest
            .updated
            .parse::<Timestamp>()
            .context("updated must be an ISO-8601 timestamp")?;
        let mut repos = HashMap::new();
        let mut owners = HashMap::new();
        for (index, plugin) in manifest.plugins.iter_mut().enumerate() {
            validate_repo(&plugin.repo).with_context(|| format!("plugins[{index}].repo"))?;
            if let Some(prior) = repos.insert(&plugin.repo, index) {
                bail!("plugins[{index}].repo duplicates plugins[{prior}].repo");
            }
            ensure!(
                valid_sha(&plugin.sha),
                "plugins[{index}].sha must be a 40-character lowercase Git SHA"
            );
            for (i, file) in plugin.files.iter().enumerate() {
                let field = format!("plugins[{index}].files[{i}]");
                managed_path(file).with_context(|| field.clone())?;
                if let Some(owner) = owners.insert(file.clone(), &plugin.repo) {
                    bail!("{field} ({file}) is already owned by {owner}");
                }
            }
            plugin.files.sort_unstable();
        }
        Ok(manifest)
    }

    pub fn serialize_yaml(&mut self) -> Result<Vec<u8>> {
        self.updated = format!("{:.3}", Timestamp::now());
        self.plugins.sort_unstable_by(|a, b| a.repo.cmp(&b.repo));
        for plugin in &mut self.plugins {
            plugin.files.sort_unstable();
        }
        Ok(serde_yaml_ng::to_string(self)?.into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENTRY: &str = "- repo: foo/bar\n  sha: 0123456789abcdef0123456789abcdef01234567\n  files: [themes/a.theme, functions/b.fish]\n";

    fn load(entries: &str) -> Result<Manifest> {
        let fish = tempfile::tempdir()?;
        let path = fish.path().join("tacklebox.yaml");
        fs::write(
            &path,
            format!("updated: '2026-05-30T00:00:00.000Z'\nplugins:\n{entries}"),
        )?;
        Manifest::load(&path)
    }

    #[test]
    fn repo_requires_two_safe_github_components() {
        for repo in [
            "", "user/", "/repo", "a/b/c", "a/b c", "a/..", "./a", "a/b?c", "a/b#c",
        ] {
            assert!(validate_repo(repo).is_err(), "{repo}");
        }
        validate_repo("Foo-1/.bar_baz.fish").unwrap();
    }

    #[test]
    fn blank_file_list_is_not_an_empty_list() {
        let blank = ENTRY.replace("[themes/a.theme, functions/b.fish]", "");
        let err = load(&blank).unwrap_err();
        assert!(format!("{err:#}").contains("files"), "{err:#}");
    }

    #[test]
    fn invalid_fields_identify_the_plugin_and_field() {
        for (bad, field) in [
            (ENTRY.replace("foo/bar", "foo"), "repo"),
            (ENTRY.replace("0123", "ABCD"), "sha"),
            (ENTRY.replace("0123", ""), "sha"),
            (ENTRY.replace("themes/a.theme", "../a.theme"), "files[0]"),
        ] {
            let err = load(&bad).unwrap_err();
            assert!(
                format!("{err:#}").contains(&format!("plugins[0].{field}")),
                "{err:#}"
            );
        }
    }

    #[test]
    fn duplicate_repositories_and_files_are_rejected() {
        let duplicate = ENTRY.repeat(2);
        let err = load(&duplicate).unwrap_err();
        assert!(
            format!("{err:#}").contains("duplicates plugins[0].repo"),
            "{err:#}"
        );
        let err = load(&duplicate.replacen("foo/bar", "a/b", 1)).unwrap_err();
        assert!(
            format!("{err:#}").contains("already owned by a/b"),
            "{err:#}"
        );
    }

    #[test]
    fn serialization_sorts_plugins_and_files_and_refreshes_timestamp() -> Result<()> {
        let mut manifest = load(ENTRY)?;
        let updated = manifest.updated.clone();
        manifest.plugins.push(Plugin {
            repo: "a/b".into(),
            sha: "0".repeat(40),
            files: vec![],
        });
        manifest.plugins[0].files.sort_by(|a, b| b.cmp(a));
        let saved: Manifest = serde_yaml_ng::from_slice(&manifest.serialize_yaml()?)?;
        assert_ne!(saved.updated, updated);
        assert_eq!(saved.plugins[0].repo, "a/b");
        assert_eq!(
            saved.plugins[1].files,
            ["functions/b.fish", "themes/a.theme"]
        );
        Ok(())
    }
}
