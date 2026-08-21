/**
 * tackle — Fish plugin manager
 *
 * Stateless, idempotent: a YAML manifest at `<fish_dir>/tacklebox.yaml` lists each
 * plugin as `repo + sha + files`, and `sync` reconciles
 * `<fish_dir>/{functions,completions,conf.d,themes}/` against the latest HEAD of each repo.
 *
 * Plugin files are written straight into the live fish config. If your fish dir is
 * managed by a dotfile manager (chezmoi, stow, etc.), re-fold updates back into your
 * source tree after a tackle command (e.g. `chezmoi re-add ~/.config/fish`).
 *
 * Run in dev mode:
 *   deno task cli <command> [options]
 *   deno task check  (type check)
 *   deno task test   (run tests)
 *
 * Install as global binary:
 *   deno task install
 *   then...
 *   tackle <command> [options]
 */

import { join } from '@std/path';
import { Command } from '@cliffy/command';
import { CompletionsCommand } from '@cliffy/command/completions';
import { cyan, dim, green, italic, magenta, red, yellow } from '@std/fmt/colors';
import { isValidRepo, loadManifest as readManifest, type Manifest } from './lib/manifest.ts';
import { applyFileTransaction } from './lib/transaction.ts';

export { isValidRepo, type Manifest, type PluginEntry } from './lib/manifest.ts';

// ============================================================================
// Configuration
// ============================================================================

const ENV_FISH_DIR = 'TACKLE_FISH_DIR';
const MANIFEST_NAME = 'tacklebox.yaml';

// Subdirs we mirror from each plugin repo into the user's fish config.
const PLUGIN_DIRS = ['functions', 'completions', 'conf.d', 'themes'] as const;
type PluginDir = (typeof PLUGIN_DIRS)[number];

// Extensions copied from each subdir; anything else (README, LICENSE, etc.) is skipped.
const ALLOWED_EXTS: Record<PluginDir, string[]> = {
  functions: ['.fish'],
  completions: ['.fish'],
  'conf.d': ['.fish'],
  themes: ['.theme'],
};

// ============================================================================
// Types
// ============================================================================

interface PluginFile {
  relPath: string; // path relative to FISH_BASE
  sourcePath: string; // absolute path in the extracted clone
}

// ============================================================================
// Pure helpers (exported for tests)
// ============================================================================

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function findConflicts(
  repo: string,
  files: string[],
  manifest: Manifest,
): Array<{ file: string; owner: string }> {
  const conflicts: Array<{ file: string; owner: string }> = [];
  for (const file of files) {
    for (const other of manifest.plugins) {
      if (other.repo === repo) continue;
      if (other.files.includes(file)) {
        conflicts.push({ file, owner: other.repo });
      }
    }
  }
  return conflicts;
}

// ============================================================================
// Fish config dir resolution
// ============================================================================

function fishDir(): string {
  const explicit = Deno.env.get(ENV_FISH_DIR);
  if (explicit) return explicit;
  const xdg = Deno.env.get('XDG_CONFIG_HOME');
  if (xdg) return join(xdg, 'fish');
  const home = Deno.env.get('HOME');
  if (!home) {
    throw new Error(
      `HOME not set; cannot locate fish config dir. Set ${ENV_FISH_DIR} to override.`,
    );
  }
  return join(home, '.config', 'fish');
}

function manifestPath(): string {
  return join(fishDir(), MANIFEST_NAME);
}

// ============================================================================
// Manifest I/O
// ============================================================================

async function loadManifest(): Promise<Manifest> {
  return await readManifest(manifestPath());
}

// ============================================================================
// git/GitHub I/O
// ============================================================================

async function fetchRemoteSha(repo: string): Promise<string> {
  const cmd = new Deno.Command('git', {
    args: ['ls-remote', `https://github.com/${repo}.git`, 'HEAD'],
    stdout: 'piped',
    stderr: 'piped',
  });
  const { code, stdout, stderr } = await cmd.output();
  if (code !== 0) {
    throw new Error(
      `git ls-remote ${repo}: ${new TextDecoder().decode(stderr).trim()}`,
    );
  }
  const out = new TextDecoder().decode(stdout).trim();
  const sha = out.split(/\s+/)[0] ?? '';
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`unexpected ls-remote output for ${repo}: ${out}`);
  }
  return sha;
}

async function shallowClone(
  repo: string,
): Promise<{ sha: string; dir: string }> {
  const dir = await Deno.makeTempDir({ prefix: 'tackle-' });
  const clone = new Deno.Command('git', {
    args: ['clone', '--depth=1', '--quiet', `https://github.com/${repo}.git`, dir],
    stderr: 'piped',
  });
  const { code, stderr } = await clone.output();
  if (code !== 0) {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    throw new Error(
      `git clone ${repo}: ${new TextDecoder().decode(stderr).trim()}`,
    );
  }
  const revparse = new Deno.Command('git', {
    args: ['-C', dir, 'rev-parse', 'HEAD'],
    stdout: 'piped',
  });
  const sha = new TextDecoder().decode((await revparse.output()).stdout).trim();
  return { sha, dir };
}

// ============================================================================
// File operations
// ============================================================================

async function collectPluginFiles(cloneDir: string): Promise<PluginFile[]> {
  const files: PluginFile[] = [];
  for (const subdir of PLUGIN_DIRS) {
    const exts = ALLOWED_EXTS[subdir];
    const dir = join(cloneDir, subdir);
    try {
      const stat = await Deno.stat(dir);
      if (!stat.isDirectory) continue;
    } catch {
      continue;
    }
    for await (const entry of Deno.readDir(dir)) {
      if (!entry.isFile) continue;
      if (!exts.some((ext) => entry.name.endsWith(ext))) continue;
      files.push({
        relPath: `${subdir}/${entry.name}`,
        sourcePath: join(dir, entry.name),
      });
    }
  }
  return files;
}

async function cleanupClone(dir: string): Promise<void> {
  await Deno.remove(dir, { recursive: true }).catch(() => {});
}

// ============================================================================
// Completion helpers
// ============================================================================

async function getInstalledRepos(): Promise<string[]> {
  try {
    const m = await loadManifest();
    return m.plugins.map((p) => p.repo).sort();
  } catch {
    return [];
  }
}

// ============================================================================
// Command: list
// ============================================================================

async function listPlugins(): Promise<boolean> {
  const manifest = await loadManifest();
  if (manifest.plugins.length === 0) {
    console.log(dim('No plugins installed.'));
    return true;
  }
  const updated = manifest.updated === new Date(0).toISOString() ? 'never' : manifest.updated;
  console.log(`${dim(italic('Last sync:'))} ${updated}\n`);
  for (const p of manifest.plugins) {
    const count = `${p.files.length} file${p.files.length === 1 ? '' : 's'}`;
    console.log(
      `  ${magenta(p.repo)}  ${dim(`@ ${shortSha(p.sha)}`)}  ${dim(`(${count})`)}`,
    );
  }
  return true;
}

// ============================================================================
// Command: add
// ============================================================================

async function addPlugin(repo: string): Promise<boolean> {
  if (!isValidRepo(repo)) {
    console.error(`${red('❌ Error:')} Invalid repo ${magenta(repo)}`);
    console.error(`   ${dim(italic('Expected:'))} <user>/<repo>`);
    return false;
  }

  const manifest = await loadManifest();
  if (manifest.plugins.some((p) => p.repo === repo)) {
    console.error(`${red('❌ Error:')} ${magenta(repo)} is already installed`);
    console.error(
      `   ${dim(italic('To update:'))} ${dim(italic(`tackle sync ${repo}`))}`,
    );
    return false;
  }

  console.log(`${cyan('Cloning')} ${magenta(repo)}...`);
  const { sha, dir } = await shallowClone(repo);
  try {
    console.log(`   ${dim(italic('HEAD:'))} ${shortSha(sha)}`);
    const files = await collectPluginFiles(dir);
    if (files.length === 0) {
      console.error(
        `${red('❌ Error:')} No plugin files found in ${magenta(repo)}`,
      );
      return false;
    }
    const relPaths = files.map((f) => f.relPath);
    const conflicts = findConflicts(repo, relPaths, manifest);
    if (conflicts.length > 0) {
      console.error(`${red('❌ Error:')} Conflicts with installed plugins:`);
      for (const c of conflicts) {
        console.error(`   ${c.file}  ${dim('← owned by')} ${magenta(c.owner)}`);
      }
      return false;
    }
    const nextManifest: Manifest = {
      ...manifest,
      plugins: [...manifest.plugins, { repo, sha, files: relPaths }],
    };
    await applyFileTransaction({
      fishDir: fishDir(),
      manifestPath: manifestPath(),
      installs: files,
      removals: [],
      manifest: nextManifest,
    });
    const count = `${files.length} file${files.length === 1 ? '' : 's'}`;
    console.log(
      `${green('✅ Added')} ${magenta(repo)} ${dim(`(${count})`)}`,
    );
    for (const f of files) console.log(`   ${dim(f.relPath)}`);
    console.log(
      `\n${dim(italic('Start a new fish session to load the plugin.'))}`,
    );
    return true;
  } finally {
    await cleanupClone(dir);
  }
}

// ============================================================================
// Command: remove
// ============================================================================

async function removePlugin(repo: string): Promise<boolean> {
  const manifest = await loadManifest();
  const idx = manifest.plugins.findIndex((p) => p.repo === repo);
  if (idx === -1) {
    console.error(`${red('❌ Error:')} ${magenta(repo)} not in manifest`);
    return false;
  }
  const plugin = manifest.plugins[idx];
  const nextManifest: Manifest = {
    ...manifest,
    plugins: manifest.plugins.filter((entry) => entry.repo !== repo),
  };
  await applyFileTransaction({
    fishDir: fishDir(),
    manifestPath: manifestPath(),
    installs: [],
    removals: plugin.files,
    manifest: nextManifest,
  });
  const count = `${plugin.files.length} file${plugin.files.length === 1 ? '' : 's'}`;
  console.log(
    `${green('✅ Removed')} ${magenta(repo)} ${dim(`(${count})`)}`,
  );
  console.log(
    `\n${dim(italic('Start a new fish session to drop the plugin from your shell.'))}`,
  );
  return true;
}

// ============================================================================
// Command: sync
// ============================================================================

async function syncPlugins(
  opts: { repo?: string; force: boolean },
): Promise<boolean> {
  let manifest = await loadManifest();
  const targets = opts.repo
    ? manifest.plugins.filter((plugin) => plugin.repo === opts.repo).map((plugin) => plugin.repo)
    : manifest.plugins.map((plugin) => plugin.repo);
  if (targets.length === 0 && opts.repo) {
    console.error(`${red('Error:')} ${magenta(opts.repo)} not in manifest`);
    return false;
  }
  if (targets.length === 0) {
    console.log(yellow('No plugins to sync'));
    return true;
  }
  let updated = 0;
  let skipped = 0;
  let failed = 0;

  for (const repo of targets) {
    const plugin = manifest.plugins.find((entry) => entry.repo === repo)!;
    console.log(`${cyan('Checking')} ${magenta(plugin.repo)}...`);
    let remoteSha: string;
    try {
      remoteSha = await fetchRemoteSha(plugin.repo);
    } catch (err) {
      console.error(
        `   ${red('❌')} ${err instanceof Error ? err.message : err}`,
      );
      failed++;
      continue;
    }
    if (remoteSha === plugin.sha && !opts.force) {
      console.log(`   ${dim(`up to date (${shortSha(remoteSha)})`)}`);
      skipped++;
      continue;
    }
    const arrow = `${shortSha(plugin.sha)} → ${shortSha(remoteSha)}`;
    const suffix = opts.force && remoteSha === plugin.sha ? dim(' (forced)') : '';
    console.log(`   ${dim(arrow)}${suffix}`);

    let dir: string | null = null;
    try {
      ({ sha: remoteSha, dir } = await shallowClone(plugin.repo));
      const files = await collectPluginFiles(dir);
      if (files.length === 0) {
        console.error(`   ${red('❌')} No plugin files found, skipping`);
        failed++;
        continue;
      }
      const newRels = files.map((f) => f.relPath);
      const newRelSet = new Set(newRels);
      const stale = plugin.files.filter((f) => !newRelSet.has(f));
      const otherPluginsOnly: Manifest = {
        ...manifest,
        plugins: manifest.plugins.filter((p) => p.repo !== plugin.repo),
      };
      const conflicts = findConflicts(plugin.repo, newRels, otherPluginsOnly);
      if (conflicts.length > 0) {
        console.error(`   ${red('❌')} Conflicts:`);
        for (const c of conflicts) {
          console.error(
            `      ${c.file}  ${dim('← owned by')} ${magenta(c.owner)}`,
          );
        }
        failed++;
        continue;
      }
      if (stale.length > 0) {
        const word = stale.length === 1 ? 'file' : 'files';
        console.log(
          `   ${yellow(`Removing ${stale.length} stale ${word}`)}`,
        );
      }
      const nextManifest: Manifest = {
        ...manifest,
        plugins: manifest.plugins.map((entry) =>
          entry.repo === plugin.repo ? { ...entry, sha: remoteSha, files: newRels } : entry
        ),
      };
      await applyFileTransaction({
        fishDir: fishDir(),
        manifestPath: manifestPath(),
        installs: files,
        removals: stale,
        manifest: nextManifest,
      });
      manifest = nextManifest;
      updated++;
    } catch (err) {
      console.error(
        `   ${red('❌')} ${err instanceof Error ? err.message : err}`,
      );
      failed++;
    } finally {
      if (dir) await cleanupClone(dir);
    }
  }

  const parts = [
    updated > 0 ? green(`${updated} updated`) : null,
    skipped > 0 ? dim(`${skipped} up to date`) : null,
    failed > 0 ? red(`${failed} failed`) : null,
  ].filter(Boolean);
  const resultIcon = failed > 0 ? red('❌') : green('✅');
  console.log(
    parts.length > 0 ? `\n${resultIcon} ${parts.join(', ')}` : `${resultIcon} Nothing to do`,
  );
  if (updated > 0) {
    console.log(
      `\n${dim(italic('Start a new fish session to load the updates.'))}`,
    );
  }
  return failed === 0;
}

// ============================================================================
// CLI Definition with Cliffy
// ============================================================================

const cli = new Command()
  .name('tackle')
  .version('0.1.0')
  .description('Fish plugin manager')
  .meta('Author', 'winnie [gwenwindflower@gh] + Claude Code')
  .meta('Fish dir env override', ENV_FISH_DIR)
  .globalComplete('installed-plugin', () => getInstalledRepos());

// list
cli
  .command('list')
  .alias('ls')
  .description('List installed plugins')
  .example('Show plugins', 'tackle list')
  .action(async () => {
    const ok = await listPlugins();
    Deno.exit(ok ? 0 : 1);
  });

// add
cli
  .command('add <repo:string>')
  .description('Install a plugin from a GitHub <user>/<repo>')
  .example('Add fzf.fish', 'tackle add patrickf1/fzf.fish')
  .action(async (_options, repo) => {
    const ok = await addPlugin(repo);
    Deno.exit(ok ? 0 : 1);
  });

// remove
cli
  .command('remove <repo:string:installed-plugin>')
  .alias('rm')
  .description('Uninstall a plugin')
  .example('Remove autopair', 'tackle remove jorgebucaran/autopair.fish')
  .action(async (_options, repo) => {
    const ok = await removePlugin(repo);
    Deno.exit(ok ? 0 : 1);
  });

// sync
cli
  .command('sync [repo:string:installed-plugin]')
  .alias('update')
  .description('Update plugins to latest HEAD; all plugins if no repo given')
  .option('-f, --force', 'Re-download even if SHA unchanged', { default: false })
  .example('Sync all', 'tackle sync')
  .example('Sync one', 'tackle sync patrickf1/fzf.fish')
  .example('Force re-download', 'tackle sync --force')
  .action(async (options, repo) => {
    const ok = await syncPlugins({ repo, force: options.force });
    Deno.exit(ok ? 0 : 1);
  });

// completions
cli.command('completions', new CompletionsCommand());

// ============================================================================
// Entry Point
// ============================================================================

if (import.meta.main) {
  try {
    await cli.parse(Deno.args);
  } catch (err) {
    console.error(
      `${red('Fatal:')} ${err instanceof Error ? err.message : err}`,
    );
    Deno.exit(1);
  }
}
