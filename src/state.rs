use crate::{
    Directories,
    directories::{config_home, fish_dir},
    git,
    manifest::{Manifest, Plugin, validate_repo},
    transaction,
};
use anyhow::{Context, Result, ensure};
use std::path::PathBuf;

pub struct State {
    dirs: Directories,
    path: PathBuf,
    manifest: Manifest,
}

fn count(n: usize) -> String {
    format!("{n} file{}", if n == 1 { "" } else { "s" })
}

impl State {
    pub fn load() -> Result<Self> {
        let home = config_home()?;
        let tackle = home.join("tackle");
        let fish = fish_dir(&home);
        let dirs = Directories::load(&fish, &tackle)?;
        let path = tackle.join("tacklebox.yaml");
        let manifest = Manifest::load(&path)?;
        Ok(Self {
            dirs,
            path,
            manifest,
        })
    }

    fn plugin(&self, repo: &str) -> Option<&Plugin> {
        self.manifest.plugins.iter().find(|p| p.repo == repo)
    }

    pub fn repos(&self) -> impl Iterator<Item = &str> {
        self.manifest.plugins.iter().map(|p| p.repo.as_str())
    }

    pub fn list(&self) {
        if self.manifest.plugins.is_empty() {
            println!("No plugins installed.");
            return;
        }
        println!("Last sync: {}\n", self.manifest.updated);
        for p in &self.manifest.plugins {
            println!(
                "  {}  @ {}  ({})",
                p.repo,
                &p.sha[..7],
                count(p.files.len())
            );
        }
    }

    fn apply(&mut self, repo: &str, install: Option<(Plugin, &std::path::Path)>) -> Result<()> {
        let mut next = self.manifest.clone();
        next.plugins.retain(|p| p.repo != repo);
        let mut installs = Vec::new();
        let mut stale = self
            .plugin(repo)
            .map(|p| p.files.clone())
            .unwrap_or_default();
        if let Some((plugin, root)) = install {
            for file in &plugin.files {
                for owner in &next.plugins {
                    ensure!(
                        !owner.files.contains(file),
                        "{file} is already owned by {}",
                        owner.repo
                    );
                }
                installs.push((root.join(file), self.dirs.resolve(file)?));
            }
            stale.retain(|f| !plugin.files.contains(f));
            next.plugins.push(plugin);
        }
        let removals = stale
            .iter()
            .map(|f| self.dirs.resolve(f))
            .collect::<Result<Vec<_>>>()?;
        transaction::apply(&installs, &removals, &self.path, &next.serialize_yaml()?)?;
        self.manifest = next;
        Ok(())
    }

    fn install(&mut self, repo: &str) -> Result<()> {
        let dir = tempfile::tempdir()?;
        let plugin = git::checkout(repo, dir.path())?;
        self.apply(repo, Some((plugin, dir.path())))
    }

    pub fn add(&mut self, repo: &str) -> Result<()> {
        validate_repo(repo)?;
        ensure!(
            self.plugin(repo).is_none(),
            "{repo} is already installed. Run tackle sync {repo} to update it."
        );
        println!("Cloning {repo}...");
        self.install(repo)?;
        let plugin = self.plugin(repo).context("Missing installed plugin")?;
        println!(
            "Added {repo} @ {} ({})",
            &plugin.sha[..7],
            count(plugin.files.len())
        );
        for file in &plugin.files {
            println!("  {file}");
        }
        println!("Start a new fish session to load the plugin.");
        Ok(())
    }

    pub fn remove(&mut self, repo: &str) -> Result<()> {
        let n = self
            .plugin(repo)
            .with_context(|| format!("{repo} not in manifest"))?
            .files
            .len();
        self.apply(repo, None)?;
        println!("Removed {repo} ({})", count(n));
        println!("Start a new fish session to drop the plugin.");
        Ok(())
    }

    fn update(&mut self, repo: &str, force: bool) -> Result<bool> {
        println!("Checking {repo}...");
        let prior = &self
            .plugin(repo)
            .with_context(|| format!("{repo} not in manifest. Run tackle add {repo} first."))?
            .sha;
        let remote = git::remote_sha(repo)?;
        if &remote == prior && !force {
            println!("  up to date ({})", &prior[..7]);
            return Ok(false);
        }
        let old = prior[..7].to_owned();
        self.install(repo)?;
        let plugin = self.plugin(repo).context("Missing installed plugin")?;
        println!(
            "  {old} → {}{}",
            &plugin.sha[..7],
            if force { " (forced)" } else { "" }
        );
        Ok(true)
    }

    pub fn sync(&mut self, target: Option<String>, force: bool) -> bool {
        let repos = match target {
            Some(repo) => vec![repo],
            None => self.repos().map(str::to_owned).collect(),
        };
        if repos.is_empty() {
            println!("No plugins to sync");
            return true;
        }
        let (mut updated, mut skipped, mut failed) = (0, 0, 0);
        for repo in repos {
            match self.update(&repo, force) {
                Ok(true) => updated += 1,
                Ok(false) => skipped += 1,
                Err(error) => {
                    eprintln!("{repo}: {error:#}");
                    failed += 1;
                }
            }
        }
        let status = if failed > 0 { "❌" } else { "✅" };
        println!("{status} {updated} updated, {skipped} up to date, {failed} failed");
        if updated > 0 {
            println!("Start a new fish session to load the updates.");
        }
        failed == 0
    }
}
