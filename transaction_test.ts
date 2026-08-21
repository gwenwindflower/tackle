import { assertEquals, assertRejects } from '@std/assert';
import { ensureDir, exists } from '@std/fs';
import { dirname, join } from '@std/path';
import { applyFileTransaction } from './lib/transaction.ts';
import { type Manifest, saveManifest } from './lib/manifest.ts';

const sha = 'd'.repeat(40);

async function write(path: string, contents: string): Promise<void> {
  await ensureDir(dirname(path));
  await Deno.writeTextFile(path, contents);
}

async function fixture(): Promise<{
  root: string;
  fishDir: string;
  manifestPath: string;
  sourceDir: string;
  nextManifest: Manifest;
}> {
  const root = await Deno.makeTempDir({ prefix: 'tackle-transaction-test-' });
  const fishDir = join(root, 'fish');
  const manifestPath = join(fishDir, 'tacklebox.yaml');
  const sourceDir = join(root, 'source');
  const currentManifest: Manifest = {
    updated: '2026-05-30T00:00:00.000Z',
    plugins: [{ repo: 'foo/bar', sha, files: ['functions/current.fish'] }],
  };
  const nextManifest: Manifest = {
    updated: currentManifest.updated,
    plugins: [{
      repo: 'foo/bar',
      sha: 'e'.repeat(40),
      files: ['functions/current.fish', 'functions/new.fish'],
    }],
  };

  await write(join(fishDir, 'functions/current.fish'), 'current\n');
  await write(join(fishDir, 'functions/stale.fish'), 'stale\n');
  await write(join(sourceDir, 'current.fish'), 'replacement\n');
  await write(join(sourceDir, 'new.fish'), 'new\n');
  await saveManifest(manifestPath, currentManifest);

  return { root, fishDir, manifestPath, sourceDir, nextManifest };
}

Deno.test('file transaction restores every file when application is interrupted', async () => {
  const test = await fixture();
  try {
    let mutations = 0;
    await assertRejects(
      () =>
        applyFileTransaction(
          {
            fishDir: test.fishDir,
            manifestPath: test.manifestPath,
            installs: [
              {
                relPath: 'functions/current.fish',
                sourcePath: join(test.sourceDir, 'current.fish'),
              },
              {
                relPath: 'functions/new.fish',
                sourcePath: join(test.sourceDir, 'new.fish'),
              },
            ],
            removals: ['functions/stale.fish'],
            manifest: test.nextManifest,
          },
          {
            afterMutation() {
              mutations++;
              if (mutations === 2) throw new Error('injected application failure');
            },
          },
        ),
      Error,
      'injected application failure',
    );

    assertEquals(
      await Deno.readTextFile(join(test.fishDir, 'functions/current.fish')),
      'current\n',
    );
    assertEquals(await Deno.readTextFile(join(test.fishDir, 'functions/stale.fish')), 'stale\n');
    assertEquals(await exists(join(test.fishDir, 'functions/new.fish')), false);
  } finally {
    await Deno.remove(test.root, { recursive: true });
  }
});

Deno.test('file transaction restores files and manifest when persistence fails', async () => {
  const test = await fixture();
  const originalManifest = await Deno.readTextFile(test.manifestPath);
  try {
    await assertRejects(
      () =>
        applyFileTransaction(
          {
            fishDir: test.fishDir,
            manifestPath: test.manifestPath,
            installs: [{
              relPath: 'functions/current.fish',
              sourcePath: join(test.sourceDir, 'current.fish'),
            }],
            removals: ['functions/stale.fish'],
            manifest: test.nextManifest,
          },
          {
            async saveManifest(path) {
              await Deno.writeTextFile(path, 'partial');
              throw new Error('injected manifest failure');
            },
          },
        ),
      Error,
      'injected manifest failure',
    );

    assertEquals(
      await Deno.readTextFile(join(test.fishDir, 'functions/current.fish')),
      'current\n',
    );
    assertEquals(await Deno.readTextFile(join(test.fishDir, 'functions/stale.fish')), 'stale\n');
    assertEquals(await Deno.readTextFile(test.manifestPath), originalManifest);
  } finally {
    await Deno.remove(test.root, { recursive: true });
  }
});
