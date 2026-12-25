mod directories;
mod git;
mod manifest;
mod state;
mod transaction;

use anyhow::Result;
use clap::{CommandFactory, Parser, Subcommand};
use clap_complete::{ArgValueCandidates, CompleteEnv, CompletionCandidate, env::Shells};
use directories::Directories;
use state::State;
use std::process::ExitCode;

#[derive(Parser)]
#[command(
    version,
    about,
    disable_help_subcommand = true,
    after_help = "Set directory overrides in ~/.config/tackle/tackle.yaml or $XDG_CONFIG_HOME/tackle/tackle.yaml."
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Action>,
}

#[derive(Subcommand)]
enum Action {
    /// Show installed plugins and their revisions
    #[command(visible_alias = "ls")]
    List,
    /// Install a GitHub plugin
    Add {
        #[arg(value_name = "OWNER/REPO")]
        repo: String,
    },
    /// Delete a plugin and its tracked files
    #[command(visible_alias = "rm")]
    Remove {
        #[arg(add = ArgValueCandidates::new(installed))]
        repo: String,
    },
    /// Update one plugin or all installed plugins
    #[command(visible_alias = "update")]
    Sync {
        #[arg(add = ArgValueCandidates::new(installed))]
        repo: Option<String>,
        /// Restore plugin files even when HEAD is unchanged
        #[arg(short, long)]
        force: bool,
    },
    /// Print shell completions
    Completions {
        #[arg(value_parser=["fish","bash","zsh"])]
        shell: Option<String>,
    },
}

const COMPLETE: &str = "TACKLE_COMPLETE";

fn installed() -> Vec<CompletionCandidate> {
    let Ok(state) = State::load() else {
        return Vec::new();
    };
    state.repos().map(CompletionCandidate::new).collect()
}

fn completions(shell: Option<&str>) -> Result<()> {
    let mut cli = Cli::command();
    let Some(shell) = shell else {
        cli.build();
        cli.find_subcommand_mut("completions")
            .unwrap()
            .print_help()?;
        return Ok(());
    };
    Shells::builtins()
        .completer(shell)
        .unwrap()
        .write_registration(
            COMPLETE,
            "tackle",
            "tackle",
            "tackle",
            &mut std::io::stdout(),
        )?;
    Ok(())
}

fn run() -> Result<ExitCode> {
    CompleteEnv::with_factory(Cli::command)
        .var(COMPLETE)
        .complete();
    match Cli::parse().command {
        None => Cli::command().print_help()?,
        Some(Action::Completions { shell }) => completions(shell.as_deref())?,
        Some(Action::List) => State::load()?.list(),
        Some(Action::Add { repo }) => State::load()?.add(&repo)?,
        Some(Action::Remove { repo }) => State::load()?.remove(&repo)?,
        Some(Action::Sync { repo, force }) => {
            if !State::load()?.sync(repo, force) {
                return Ok(ExitCode::FAILURE);
            }
        }
    }
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    run().unwrap_or_else(|error| {
        eprintln!("Error: {error:#}");
        ExitCode::FAILURE
    })
}
