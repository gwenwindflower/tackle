/**
 * Integration tests for tackle.
 *
 * Spawns the CLI in a subprocess against a temp fish dir (TACKLE_FISH_DIR) so
 * the user's real fish config is never touched. Network-dependent paths
 * (real `add` / `sync` against GitHub) are intentionally skipped so the suite
 * stays offline-safe.
 *
 * Tests run sequentially within this file (Deno's default) and share `tmpDir`
 * + `env`. The final test cleans up the temp dir.
 */

import { dirname, join } from '@std/path';
import { ensureDir, exists } from '@std/fs';
import { assert, assertEquals } from '@std/assert';

// ── Shared state ───────────────────────────────────────────────────

const tmpDir = await Deno.makeTempDir({ prefix: 'tackle-test-' });
const env = { TACKLE_FISH_DIR: tmpDir };

// ── Helpers ────────────────────────────────────────────────────────

async function runTackle(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const scriptPath = new URL('./tackle.ts', import.meta.url).pathname;
  const cmd = new Deno.Command('deno', {
    args: [
      'run',
      '--allow-read',
      '--allow-write',
      '--allow-env=HOME,XDG_CONFIG_HOME,TACKLE_FISH_DIR',
      '--allow-run=git',
      scriptPath,
      ...args,
    ],
    env,
    stdout: 'piped',
    stderr: 'piped',
  });
  const { code, stdout, stderr } = await cmd.output();
  return {
    code,
    stdout: new TextDecoder().decode(stdout),
    stderr: new TextDecoder().decode(stderr),
  };
}

async function writeManifest(yaml: string): Promise<void> {
  const path = join(tmpDir, 'tacklebox.yaml');
  await ensureDir(dirname(path));
  await Deno.writeTextFile(path, yaml);
}

// ── Tests ──────────────────────────────────────────────────────────

Deno.test('help command shows usage', async () => {
  const r = await runTackle(['--help']);
  assertEquals(r.code, 0);
  assert(r.stdout.includes('tackle'));
});

Deno.test('version command shows version', async () => {
  const r = await runTackle(['--version']);
  assertEquals(r.code, 0);
  assert(r.stdout.includes('0.1.0'));
});

Deno.test('list shows empty state when no manifest exists', async () => {
  const r = await runTackle(['list']);
  assertEquals(r.code, 0);
  assert(r.stdout.toLowerCase().includes('no plugins'));
});

Deno.test('list alias `ls` works', async () => {
  const r = await runTackle(['ls']);
  assertEquals(r.code, 0);
});

Deno.test('add rejects invalid repo format', async () => {
  const r = await runTackle(['add', 'not-a-valid-repo']);
  assert(r.code !== 0);
  assert(r.stderr.includes('Invalid repo'));
});

Deno.test('add rejects repo already in manifest', async () => {
  await writeManifest(
    [
      "updated: '2026-05-30T00:00:00.000Z'",
      'plugins:',
      '  - repo: foo/bar',
      '    sha: dd1f559c01cde4cf0d16581b60e20d29f33c0665',
      '    files:',
      '      - functions/hello.fish',
      '',
    ].join('\n'),
  );
  const r = await runTackle(['add', 'foo/bar']);
  assert(r.code !== 0);
  assert(r.stderr.includes('already installed'));
});

Deno.test('list shows installed plugins from manifest', async () => {
  const r = await runTackle(['list']);
  assertEquals(r.code, 0);
  assert(r.stdout.includes('foo/bar'));
});

Deno.test('remove rejects plugin not in manifest', async () => {
  const r = await runTackle(['remove', 'baz/qux']);
  assert(r.code !== 0);
  assert(r.stderr.includes('not in manifest'));
});

Deno.test('remove deletes plugin entry and tracked files', async () => {
  const fishFile = join(tmpDir, 'functions/hello.fish');
  await ensureDir(dirname(fishFile));
  await Deno.writeTextFile(fishFile, 'function hello; echo hi; end\n');

  const r = await runTackle(['remove', 'foo/bar']);
  assertEquals(r.code, 0);
  assert(!(await exists(fishFile)));

  const list = await runTackle(['list']);
  assert(list.stdout.toLowerCase().includes('no plugins'));
});

Deno.test('remove alias `rm` recognized', async () => {
  const r = await runTackle(['rm', 'nobody/here']);
  assert(r.code !== 0);
  assert(r.stderr.includes('not in manifest'));
});

Deno.test('sync with empty manifest reports nothing to do', async () => {
  const r = await runTackle(['sync']);
  assertEquals(r.code, 0);
  assert(r.stdout.toLowerCase().includes('no plugins'));
});

Deno.test('sync <unknown-repo> reports not in manifest', async () => {
  const r = await runTackle(['sync', 'nobody/here']);
  assertEquals(r.code, 0);
  assert(r.stdout.includes('not in manifest'));
});

Deno.test('sync alias `update` works', async () => {
  const r = await runTackle(['update']);
  assertEquals(r.code, 0);
});

Deno.test('unknown command fails with helpful message', async () => {
  const r = await runTackle(['unknown-command']);
  assertEquals(r.code, 2);
  assert(r.stderr.includes('Unknown command'));
});

Deno.test('completions fish outputs valid fish completion script', async () => {
  const r = await runTackle(['completions', 'fish']);
  assertEquals(r.code, 0);
  assert(r.stdout.includes('complete -c tackle'));
  for (const sub of ['list', 'add', 'remove', 'sync']) {
    assert(r.stdout.includes(sub), `expected '${sub}' in fish completions`);
  }
});

Deno.test('completions fish writes only to stdout', async () => {
  const r = await runTackle(['completions', 'fish']);
  assertEquals(r.code, 0);
  assertEquals(r.stderr, '');
});

Deno.test('completions bash outputs bash completion script', async () => {
  const r = await runTackle(['completions', 'bash']);
  assertEquals(r.code, 0);
  assert(r.stdout.includes('tackle'));
  assert(r.stdout.includes('complete'));
});

Deno.test('completions zsh outputs zsh completion script', async () => {
  const r = await runTackle(['completions', 'zsh']);
  assertEquals(r.code, 0);
  assert(r.stdout.includes('tackle'));
  assert(r.stdout.includes('compdef'));
});

Deno.test('completions with no shell arg shows help', async () => {
  const r = await runTackle(['completions']);
  assertEquals(r.code, 0);
  assert(r.stdout.includes('completions'));
});

Deno.test('completions with invalid shell name fails', async () => {
  const r = await runTackle(['completions', 'powershell']);
  assert(r.code !== 0);
});

Deno.test('cleanup test directory', async () => {
  try {
    await Deno.remove(tmpDir, { recursive: true });
  } catch {
    // ignore cleanup errors
  }
});
