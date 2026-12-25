use crate::{directories::KINDS, manifest::Plugin};
use anyhow::{Context, Result, ensure};
use std::{fs, io::ErrorKind, path::Path, process::Command};

fn run(command: &mut Command, operation: &str, repo: &str) -> Result<String> {
    let result = command
        .output()
        .context("Cannot run git. Install Git and check your PATH")?;
    ensure!(
        result.status.success(),
        "git {operation} {repo}: {}",
        String::from_utf8_lossy(&result.stderr).trim()
    );
    Ok(String::from_utf8(result.stdout)?.trim().to_string())
}

fn url(repo: &str) -> String {
    format!("https://github.com/{repo}.git")
}

fn revision(output: &str) -> Result<String> {
    let sha = output.split_whitespace().next().unwrap_or_default();
    ensure!(
        crate::manifest::valid_sha(sha),
        "Expected a Git SHA for HEAD, got {output:?}"
    );
    Ok(sha.into())
}

pub fn remote_sha(repo: &str) -> Result<String> {
    revision(&run(
        Command::new("git")
            .arg("ls-remote")
            .arg(url(repo))
            .arg("HEAD"),
        "ls-remote",
        repo,
    )?)
}

pub fn checkout(repo: &str, root: &Path) -> Result<Plugin> {
    run(
        Command::new("git")
            .args(["clone", "--quiet", "--depth=1"])
            .arg(url(repo))
            .arg(root),
        "clone",
        repo,
    )?;
    let sha = revision(&run(
        Command::new("git")
            .current_dir(root)
            .args(["rev-parse", "HEAD"]),
        "rev-parse",
        repo,
    )?)?;
    let files = collect(root)?;
    ensure!(!files.is_empty(), "No plugin files found in {repo}");
    Ok(Plugin {
        repo: repo.into(),
        sha,
        files,
    })
}

fn collect(root: &Path) -> Result<Vec<String>> {
    let mut files = Vec::new();
    for (kind, ext) in KINDS {
        let dir = root.join(kind);
        match dir.symlink_metadata() {
            Ok(meta) if !meta.is_dir() => continue,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            status => {
                status?;
            }
        }
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                let name = entry.file_name();
                let name = name.to_str().context("Non-UTF-8 filename in plugin")?;
                if name.ends_with(ext) {
                    files.push(format!("{kind}/{name}"));
                }
            }
        }
    }
    files.sort();
    Ok(files)
}
