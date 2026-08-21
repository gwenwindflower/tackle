import { assertEquals, assertThrows } from '@std/assert';
import { join } from '@std/path';
import { emptyManifest, parseManifest, saveManifest } from './lib/manifest.ts';

const sha = 'd'.repeat(40);

function manifest(files: string[] = ['functions/hello.fish']): string {
  return [
    "updated: '2026-05-30T00:00:00.000Z'",
    'plugins:',
    '  - repo: foo/bar',
    `    sha: ${sha}`,
    '    files:',
    ...files.map((file) => `      - ${file}`),
    '',
  ].join('\n');
}

Deno.test('parseManifest accepts every supported plugin directory', () => {
  const parsed = parseManifest(
    manifest([
      'functions/hello.fish',
      'completions/hello.fish',
      'conf.d/hello.fish',
      'themes/hello.theme',
    ]),
    '/fish/tacklebox.yaml',
  );

  assertEquals(parsed.plugins[0].files, [
    'completions/hello.fish',
    'conf.d/hello.fish',
    'functions/hello.fish',
    'themes/hello.theme',
  ]);
});

for (
  const [file, reason] of [
    ['../outside.fish', 'supported plugin directory'],
    ['functions/../../outside.fish', 'directly inside'],
    ['/tmp/outside.fish', 'supported plugin directory'],
    ['functions/nested/hello.fish', 'directly inside'],
    ['functions/hello.txt', '.fish'],
    ['themes/hello.fish', '.theme'],
    ['functions\\hello.fish', 'forward slashes'],
  ] as const
) {
  Deno.test(`parseManifest rejects unsafe managed path ${file}`, () => {
    const error = assertThrows(
      () => parseManifest(manifest([file]), '/fish/tacklebox.yaml'),
      Error,
      `plugins[0].files[0]`,
    );
    assertEquals(error.message.includes(reason), true);
  });
}

Deno.test('parseManifest rejects malformed plugin fields precisely', () => {
  const invalid = [
    "updated: '2026-05-30T00:00:00.000Z'",
    'plugins:',
    '  - repo: not-a-repo',
    '    sha: short',
    '    files: nope',
    '',
  ].join('\n');

  assertThrows(
    () => parseManifest(invalid, '/fish/tacklebox.yaml'),
    Error,
    'plugins[0].repo',
  );
});

Deno.test('parseManifest rejects duplicate repository entries', () => {
  const duplicate =
    `${manifest()}  - repo: foo/bar\n    sha: ${sha}\n    files:\n      - functions/other.fish\n`;

  assertThrows(
    () => parseManifest(duplicate, '/fish/tacklebox.yaml'),
    Error,
    'duplicates plugins[0].repo',
  );
});

Deno.test('parseManifest rejects files owned by multiple plugins', () => {
  const duplicate =
    `${manifest()}  - repo: baz/qux\n    sha: ${sha}\n    files:\n      - functions/hello.fish\n`;

  assertThrows(
    () => parseManifest(duplicate, '/fish/tacklebox.yaml'),
    Error,
    'already owned by foo/bar',
  );
});

Deno.test('saveManifest replaces the manifest without leaving staging files', async () => {
  const directory = await Deno.makeTempDir({ prefix: 'tackle-manifest-test-' });
  const path = join(directory, 'tacklebox.yaml');
  try {
    await Deno.writeTextFile(path, 'existing content');
    const value = emptyManifest();
    value.plugins.push({
      repo: 'foo/bar',
      sha,
      files: ['themes/hello.theme', 'functions/hello.fish'],
    });

    await saveManifest(path, value);

    assertEquals(parseManifest(await Deno.readTextFile(path), path), value);
    assertEquals(
      [...Deno.readDirSync(directory)].map((entry) => entry.name),
      ['tacklebox.yaml'],
    );
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});
