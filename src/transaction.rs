use anyhow::{Context, Result, ensure};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};
use tempfile::{NamedTempFile, TempPath};

fn regular_file(path: &Path) -> Result<bool> {
    match path.symlink_metadata() {
        Ok(meta) => {
            ensure!(
                meta.is_file(),
                "Expected a regular file at {}",
                path.display()
            );
            Ok(true)
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error).with_context(|| format!("Inspecting {}", path.display())),
    }
}

fn temporary_sibling(path: &Path) -> Result<NamedTempFile> {
    let dir = path.parent().context("Missing parent directory")?;
    fs::create_dir_all(dir)?;
    Ok(NamedTempFile::new_in(dir)?)
}

fn stage(source: &Path, destination: &Path) -> Result<TempPath> {
    let temporary = temporary_sibling(destination)?.into_temp_path();
    fs::copy(source, &temporary)?;
    Ok(temporary)
}

struct Change<'a> {
    destination: &'a Path,
    backup: Option<TempPath>,
}

impl Change<'_> {
    fn undo(self) -> Result<()> {
        if let Some(backup) = self.backup {
            if let Err(error) = backup.persist(self.destination) {
                let path = error.path.keep()?;
                return Err(error.error)
                    .with_context(|| format!("Backup saved at {}", path.display()));
            }
        } else {
            fs::remove_file(self.destination)?;
        }
        Ok(())
    }
}

fn change<'a>(
    changes: &mut Vec<Change<'a>>,
    destination: &'a Path,
    source: Option<&Path>,
) -> Result<()> {
    let backup = if regular_file(destination)? {
        Some(stage(destination, destination)?)
    } else {
        None
    };
    if let Some(source) = source {
        ensure!(
            regular_file(source)?,
            "Missing plugin source {}",
            source.display()
        );
        stage(source, destination)?.persist(destination)?;
    } else if backup.is_some() {
        fs::remove_file(destination)?;
    } else {
        return Ok(());
    }
    changes.push(Change {
        destination,
        backup,
    });
    Ok(())
}

fn save_manifest(manifest: &Path, yaml: &[u8]) -> Result<()> {
    regular_file(manifest)?;
    let mut temporary = temporary_sibling(manifest)?;
    temporary.write_all(yaml)?;
    temporary.persist(manifest)?;
    Ok(())
}

pub fn apply(
    installs: &[(PathBuf, PathBuf)],
    removals: &[PathBuf],
    manifest: &Path,
    yaml: &[u8],
) -> Result<()> {
    let mut changes = Vec::new();
    let result = (|| {
        for path in removals {
            change(&mut changes, path, None)
                .with_context(|| format!("Removing {}", path.display()))?;
        }
        for (source, path) in installs {
            change(&mut changes, path, Some(source))
                .with_context(|| format!("Installing {}", path.display()))?;
        }
        save_manifest(manifest, yaml).with_context(|| format!("Saving {}", manifest.display()))
    })();
    if let Err(mut error) = result {
        for change in changes.into_iter().rev() {
            let path = change.destination;
            if let Err(failure) = change.undo() {
                error = error.context(format!(
                    "Rollback failed for {}: {failure:#}",
                    path.display()
                ));
            }
        }
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_failure_restores_removed_and_replaced_files_across_directories() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mapped = root.path().join("mapped");
        fs::create_dir(&mapped)?;
        let stale = root.path().join("stale.fish");
        let existing = mapped.join("existing.fish");
        let added = mapped.join("added.fish");
        let source = root.path().join("source");
        fs::write(&stale, "stale")?;
        fs::write(&existing, "existing")?;
        fs::write(&source, "replacement")?;

        let installs = [(source.clone(), existing.clone()), (source, added.clone())];
        let manifest = root.path().join("tacklebox.yaml");
        fs::create_dir(&manifest)?;
        let update = || apply(&installs, std::slice::from_ref(&stale), &manifest, b"yaml");
        assert!(update().unwrap_err().to_string().contains("tacklebox.yaml"));
        assert_eq!(fs::read_to_string(&stale)?, "stale");
        assert_eq!(fs::read_to_string(&existing)?, "existing");
        assert!(!added.try_exists()?);
        assert_eq!(fs::read_dir(mapped)?.count(), 1);

        fs::remove_dir(&manifest)?;
        update()?;
        assert_eq!(fs::read_to_string(manifest)?, "yaml");
        assert_eq!(fs::read_to_string(existing)?, "replacement");
        assert_eq!(fs::read_to_string(added)?, "replacement");
        assert!(!stale.try_exists()?);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn refuses_to_replace_or_remove_symlinks() -> Result<()> {
        let root = tempfile::tempdir()?;
        let file = root.path().join("outside");
        let link = root.path().join("link.fish");
        let manifest = root.path().join("tacklebox.yaml");
        fs::write(&file, "untouched")?;
        fs::write(&manifest, "before")?;
        std::os::unix::fs::symlink(&file, &link)?;
        assert!(apply(&[(file.clone(), link.clone())], &[], &manifest, b"next").is_err());
        assert!(apply(&[], std::slice::from_ref(&link), &manifest, b"next").is_err());
        assert_eq!(fs::read_link(link)?, file);
        assert_eq!(fs::read_to_string(file)?, "untouched");
        assert_eq!(fs::read_to_string(manifest)?, "before");
        Ok(())
    }
}
