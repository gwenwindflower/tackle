import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { ensureDir, exists } from '@std/fs';
import { dirname, join } from '@std/path';
import { loadManifest } from './lib/manifest.ts';
import denoConfig from './deno.json' with { type: 'json' };

interface TestContext {
  root: string;
  fishDir: string;
  remotesDir: string;
  binDir: string;
}

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

const scriptPath = new URL('./tackle.ts', import.meta.url).pathname;

async function createContext(): Promise<TestContext> {
  const root = await Deno.makeTempDir({ prefix: 'tackle-integration-' });
  const context = {
    root,
    fishDir: join(root, 'fish'),
    remotesDir: join(root, 'remotes'),
    binDir: join(root, 'bin'),
  };
  await ensureDir(context.binDir);
  const gitAdapter = join(context.binDir, 'git');
  await Deno.writeTextFile(
    gitAdapter,
    `#!/usr/bin/env bash
set -euo pipefail
args=("$@")
for index in "\${!args[@]}"; do
  value="\${args[$index]}"
  if [[ "$value" =~ ^https://github.com/(.+)\\.git$ ]]; then
    args[$index]="$TACKLE_GIT_FIXTURES/\${BASH_REMATCH[1]}"
  fi
done
exec /usr/bin/git "\${args[@]}"
`,
  );
  await Deno.chmod(gitAdapter, 0o755);
  return context;
}

async function withContext(run: (context: TestContext) => Promise<void>): Promise<void> {
  const context = await createContext();
  try {
    await run(context);
  } finally {
    await Deno.remove(context.root, { recursive: true });
  }
}

async function runTackle(context: TestContext, args: string[]): Promise<CommandResult> {
  const command = new Deno.Command('deno', {
    args: [
      'run',
      '--allow-read',
      '--allow-write',
      '--allow-env=HOME,XDG_CONFIG_HOME,TACKLE_FISH_DIR',
      '--allow-run=git',
      scriptPath,
      ...args,
    ],
    env: {
      PATH: `${context.binDir}:${Deno.env.get('PATH') ?? '/usr/bin:/bin'}`,
      TACKLE_FISH_DIR: context.fishDir,
      TACKLE_GIT_FIXTURES: context.remotesDir,
    },
    stdout: 'piped',
    stderr: 'piped',
  });
  const { code, stdout, stderr } = await command.output();
  return {
    code,
    stdout: new TextDecoder().decode(stdout),
    stderr: new TextDecoder().decode(stderr),
  };
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const command = new Deno.Command('git', {
    args,
    cwd,
    stdout: 'piped',
    stderr: 'piped',
  });
  const output = await command.output();
  if (!output.success) {
    throw new Error(new TextDecoder().decode(output.stderr).trim());
  }
  return new TextDecoder().decode(output.stdout).trim();
}

async function commitRemote(
  context: TestContext,
  repo: string,
  files: Record<string, string>,
): Promise<string> {
  const directory = join(context.remotesDir, repo);
  if (!(await exists(join(directory, '.git')))) {
    await ensureDir(directory);
    await runGit(directory, ['init', '--quiet', '--initial-branch=main']);
    await runGit(directory, ['config', 'user.name', 'tackle tests']);
    await runGit(directory, ['config', 'user.email', 'tackle@example.test']);
  }
  for (const pluginDirectory of ['functions', 'completions', 'conf.d', 'themes']) {
    await Deno.remove(join(directory, pluginDirectory), { recursive: true }).catch((error) => {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    });
  }
  for (const [path, contents] of Object.entries(files)) {
    const destination = join(directory, path);
    await ensureDir(dirname(destination));
    await Deno.writeTextFile(destination, contents);
  }
  await runGit(directory, ['add', '--all']);
  await runGit(directory, ['commit', '--quiet', '--allow-empty', '-m', 'fixture revision']);
  return await runGit(directory, ['rev-parse', 'HEAD']);
}

async function writeManifest(context: TestContext, yaml: string): Promise<void> {
  await ensureDir(context.fishDir);
  await Deno.writeTextFile(join(context.fishDir, 'tacklebox.yaml'), yaml);
}

Deno.test('help and version describe the CLI', () =>
  withContext(async (context) => {
    const help = await runTackle(context, ['--help']);
    assertEquals(help.code, 0);
    assertStringIncludes(help.stdout, 'tackle');

    const version = await runTackle(context, ['--version']);
    assertEquals(version.code, 0);
    assertStringIncludes(version.stdout, denoConfig.version);
  }));

Deno.test('list and ls report an empty manifest', () =>
  withContext(async (context) => {
    for (const command of ['list', 'ls']) {
      const result = await runTackle(context, [command]);
      assertEquals(result.code, 0);
      assertStringIncludes(result.stdout.toLowerCase(), 'no plugins');
    }
  }));

Deno.test('add rejects invalid and duplicate repositories', () =>
  withContext(async (context) => {
    const invalid = await runTackle(context, ['add', 'not-a-valid-repo']);
    assert(invalid.code !== 0);
    assertStringIncludes(invalid.stderr, 'Invalid repo');

    await commitRemote(context, 'foo/bar', { 'functions/hello.fish': 'function hello\nend\n' });
    assertEquals((await runTackle(context, ['add', 'foo/bar'])).code, 0);
    const duplicate = await runTackle(context, ['add', 'foo/bar']);
    assert(duplicate.code !== 0);
    assertStringIncludes(duplicate.stderr, 'already installed');
  }));

Deno.test('add installs plugin files and records the cloned revision', () =>
  withContext(async (context) => {
    const sha = await commitRemote(context, 'foo/bar', {
      'functions/hello.fish': 'function hello\n  echo hello\nend\n',
      'completions/hello.fish': 'complete -c hello\n',
      'README.md': 'ignored\n',
    });

    const result = await runTackle(context, ['add', 'foo/bar']);

    assertEquals(result.code, 0);
    assertStringIncludes(result.stdout, 'Added');
    assertEquals(
      await Deno.readTextFile(join(context.fishDir, 'functions/hello.fish')),
      'function hello\n  echo hello\nend\n',
    );
    const manifest = await loadManifest(join(context.fishDir, 'tacklebox.yaml'));
    assertEquals(manifest.plugins, [{
      repo: 'foo/bar',
      sha,
      files: ['completions/hello.fish', 'functions/hello.fish'],
    }]);
  }));

Deno.test('add rejects ownership conflicts without changing installed state', () =>
  withContext(async (context) => {
    await commitRemote(context, 'foo/first', { 'functions/shared.fish': 'first\n' });
    await commitRemote(context, 'foo/second', { 'functions/shared.fish': 'second\n' });
    assertEquals((await runTackle(context, ['add', 'foo/first'])).code, 0);

    const conflict = await runTackle(context, ['add', 'foo/second']);

    assert(conflict.code !== 0);
    assertStringIncludes(conflict.stderr, 'owned by');
    assertEquals(
      await Deno.readTextFile(join(context.fishDir, 'functions/shared.fish')),
      'first\n',
    );
    const manifest = await loadManifest(join(context.fishDir, 'tacklebox.yaml'));
    assertEquals(manifest.plugins.map((plugin) => plugin.repo), ['foo/first']);
  }));

Deno.test('remove and rm delete tracked files and tolerate missing files', () =>
  withContext(async (context) => {
    await commitRemote(context, 'foo/bar', { 'functions/hello.fish': 'hello\n' });
    assertEquals((await runTackle(context, ['add', 'foo/bar'])).code, 0);
    await Deno.remove(join(context.fishDir, 'functions/hello.fish'));

    const removed = await runTackle(context, ['rm', 'foo/bar']);

    assertEquals(removed.code, 0);
    assertEquals((await loadManifest(join(context.fishDir, 'tacklebox.yaml'))).plugins, []);
    const missing = await runTackle(context, ['remove', 'foo/bar']);
    assert(missing.code !== 0);
    assertStringIncludes(missing.stderr, 'not in manifest');
  }));

Deno.test('sync leaves an unchanged plugin and manifest untouched', () =>
  withContext(async (context) => {
    await commitRemote(context, 'foo/bar', { 'functions/hello.fish': 'hello\n' });
    assertEquals((await runTackle(context, ['add', 'foo/bar'])).code, 0);
    const manifestPath = join(context.fishDir, 'tacklebox.yaml');
    const before = await Deno.readTextFile(manifestPath);

    const result = await runTackle(context, ['sync', 'foo/bar']);

    assertEquals(result.code, 0);
    assertStringIncludes(result.stdout, 'up to date');
    assertEquals(await Deno.readTextFile(manifestPath), before);
  }));

Deno.test('forced sync restores files from an unchanged revision', () =>
  withContext(async (context) => {
    await commitRemote(context, 'foo/bar', { 'functions/hello.fish': 'remote\n' });
    assertEquals((await runTackle(context, ['add', 'foo/bar'])).code, 0);
    const installed = join(context.fishDir, 'functions/hello.fish');
    await Deno.writeTextFile(installed, 'local edit\n');

    const result = await runTackle(context, ['sync', '--force', 'foo/bar']);

    assertEquals(result.code, 0);
    assertStringIncludes(result.stdout, 'forced');
    assertEquals(await Deno.readTextFile(installed), 'remote\n');
  }));

Deno.test('sync updates files and removes paths absent from the next revision', () =>
  withContext(async (context) => {
    await commitRemote(context, 'foo/bar', {
      'functions/current.fish': 'first\n',
      'functions/stale.fish': 'stale\n',
    });
    assertEquals((await runTackle(context, ['add', 'foo/bar'])).code, 0);
    const nextSha = await commitRemote(context, 'foo/bar', {
      'functions/current.fish': 'second\n',
      'functions/added.fish': 'added\n',
    });

    const result = await runTackle(context, ['update', 'foo/bar']);

    assertEquals(result.code, 0);
    assertEquals(await exists(join(context.fishDir, 'functions/stale.fish')), false);
    assertEquals(
      await Deno.readTextFile(join(context.fishDir, 'functions/current.fish')),
      'second\n',
    );
    assertEquals(await Deno.readTextFile(join(context.fishDir, 'functions/added.fish')), 'added\n');
    const manifest = await loadManifest(join(context.fishDir, 'tacklebox.yaml'));
    assertEquals(manifest.plugins[0].sha, nextSha);
  }));

Deno.test('multi-plugin sync persists successes and reports failures', () =>
  withContext(async (context) => {
    await commitRemote(context, 'foo/good', { 'functions/good.fish': 'first\n' });
    await commitRemote(context, 'foo/bad', { 'functions/bad.fish': 'first\n' });
    assertEquals((await runTackle(context, ['add', 'foo/good'])).code, 0);
    assertEquals((await runTackle(context, ['add', 'foo/bad'])).code, 0);
    const nextSha = await commitRemote(context, 'foo/good', { 'functions/good.fish': 'second\n' });
    await Deno.remove(join(context.remotesDir, 'foo/bad'), { recursive: true });

    const result = await runTackle(context, ['sync']);

    assert(result.code !== 0);
    assertStringIncludes(result.stdout, '1 updated');
    assertStringIncludes(result.stdout, '1 failed');
    assertStringIncludes(result.stdout, '❌');
    const manifest = await loadManifest(join(context.fishDir, 'tacklebox.yaml'));
    assertEquals(manifest.plugins.find((plugin) => plugin.repo === 'foo/good')?.sha, nextSha);
    assertEquals(await Deno.readTextFile(join(context.fishDir, 'functions/good.fish')), 'second\n');
  }));

Deno.test('targeted sync rejects a repository outside the manifest', () =>
  withContext(async (context) => {
    const result = await runTackle(context, ['sync', 'nobody/here']);
    assert(result.code !== 0);
    assertStringIncludes(result.stderr, 'not in manifest');
  }));

Deno.test('malformed manifest errors do not change managed files', () =>
  withContext(async (context) => {
    const managed = join(context.fishDir, 'functions/hello.fish');
    await ensureDir(dirname(managed));
    await Deno.writeTextFile(managed, 'preserved\n');
    await writeManifest(context, 'plugins: not-a-list\n');

    const result = await runTackle(context, ['remove', 'foo/bar']);

    assert(result.code !== 0);
    assertStringIncludes(result.stderr, 'plugins must be a list');
    assertEquals(await Deno.readTextFile(managed), 'preserved\n');
  }));

Deno.test('unsafe manifest path cannot remove a file outside the fish directory', () =>
  withContext(async (context) => {
    const outside = join(context.root, 'outside.fish');
    await Deno.writeTextFile(outside, 'preserved\n');
    await writeManifest(
      context,
      [
        "updated: '2026-05-30T00:00:00.000Z'",
        'plugins:',
        '  - repo: foo/bar',
        `    sha: ${'d'.repeat(40)}`,
        '    files:',
        '      - ../outside.fish',
        '',
      ].join('\n'),
    );

    const result = await runTackle(context, ['remove', 'foo/bar']);

    assert(result.code !== 0);
    assertStringIncludes(result.stderr, 'supported plugin directory');
    assertEquals(await Deno.readTextFile(outside), 'preserved\n');
  }));

Deno.test('unknown commands fail with Cliffy guidance', () =>
  withContext(async (context) => {
    const result = await runTackle(context, ['unknown-command']);
    assertEquals(result.code, 2);
    assertStringIncludes(result.stderr, 'Unknown command');
  }));

for (
  const [shell, marker] of [
    ['fish', 'complete -c tackle'],
    ['bash', 'complete'],
    ['zsh', 'compdef'],
  ] as const
) {
  Deno.test(`completions ${shell} emits a ${shell} script on stdout`, () =>
    withContext(async (context) => {
      const result = await runTackle(context, ['completions', shell]);
      assertEquals(result.code, 0);
      assertStringIncludes(result.stdout, marker);
      assertEquals(result.stderr, '');
    }));
}

Deno.test('completions help and invalid shells behave consistently', () =>
  withContext(async (context) => {
    const help = await runTackle(context, ['completions']);
    assertEquals(help.code, 0);
    assertStringIncludes(help.stdout, 'completions');

    const invalid = await runTackle(context, ['completions', 'powershell']);
    assert(invalid.code !== 0);
  }));
