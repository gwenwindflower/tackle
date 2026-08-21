import { ensureDir } from '@std/fs';
import { basename, dirname, isAbsolute, relative, resolve } from '@std/path';
import { type Manifest, saveManifest, validateManagedPath } from './manifest.ts';

export interface PendingPluginFile {
  relPath: string;
  sourcePath: string;
}

export interface FileTransactionPlan {
  fishDir: string;
  manifestPath: string;
  installs: PendingPluginFile[];
  removals: string[];
  manifest: Manifest;
}

export interface FileTransactionDependencies {
  saveManifest?: (path: string, manifest: Manifest) => Promise<void>;
  afterMutation?: () => void | Promise<void>;
}

interface FileSnapshot {
  destination: string;
  backup: string;
  kind: 'file' | 'symlink' | 'absent';
  linkTarget?: string;
  mode?: number | null;
}

function destinationPath(fishDir: string, relPath: string): string {
  validateManagedPath(relPath, relPath);
  const base = resolve(fishDir);
  const destination = resolve(base, relPath);
  const fromBase = relative(base, destination);
  if (
    isAbsolute(fromBase) || fromBase.startsWith(`..${Deno.build.os === 'windows' ? '\\' : '/'}`) ||
    fromBase === '..'
  ) {
    throw new Error(`${relPath} resolves outside the fish directory`);
  }
  return destination;
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await Deno.readTextFile(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  }
}

async function removeIfPresent(path: string): Promise<void> {
  try {
    await Deno.remove(path);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
}

async function writeTextAtomically(path: string, contents: string): Promise<void> {
  await ensureDir(dirname(path));
  const temporary = await Deno.makeTempFile({
    dir: dirname(path),
    prefix: `.${basename(path)}.`,
    suffix: '.rollback',
  });
  try {
    await Deno.writeTextFile(temporary, contents);
    await Deno.rename(temporary, path);
  } finally {
    await removeIfPresent(temporary);
  }
}

async function snapshotFile(destination: string, backup: string): Promise<FileSnapshot> {
  try {
    const metadata = await Deno.lstat(destination);
    if (!metadata.isFile && !metadata.isSymlink) {
      throw new Error(`Managed path is not a file: ${destination}`);
    }
    await Deno.copyFile(destination, backup);
    const target = await Deno.stat(destination);
    return {
      destination,
      backup,
      kind: metadata.isSymlink ? 'symlink' : 'file',
      linkTarget: metadata.isSymlink ? await Deno.readLink(destination) : undefined,
      mode: target.mode,
    };
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return { destination, backup, kind: 'absent' };
    }
    throw error;
  }
}

async function restoreFile(snapshot: FileSnapshot): Promise<void> {
  if (snapshot.kind === 'absent') {
    await removeIfPresent(snapshot.destination);
    return;
  }

  await ensureDir(dirname(snapshot.destination));
  if (snapshot.kind === 'symlink') {
    const current = await Deno.lstat(snapshot.destination).catch((error) => {
      if (error instanceof Deno.errors.NotFound) return null;
      throw error;
    });
    const currentTarget = current?.isSymlink ? await Deno.readLink(snapshot.destination) : null;
    if (!current?.isSymlink || currentTarget !== snapshot.linkTarget) {
      if (current) await Deno.remove(snapshot.destination, { recursive: current.isDirectory });
      await Deno.symlink(snapshot.linkTarget as string, snapshot.destination);
    }
  }
  await Deno.copyFile(snapshot.backup, snapshot.destination);
  if (snapshot.mode !== null && snapshot.mode !== undefined) {
    await Deno.chmod(snapshot.destination, snapshot.mode);
  }
}

export async function applyFileTransaction(
  plan: FileTransactionPlan,
  dependencies: FileTransactionDependencies = {},
): Promise<void> {
  const persist = dependencies.saveManifest ?? saveManifest;
  const affectedPaths = [
    ...new Set([
      ...plan.removals,
      ...plan.installs.map((file) => file.relPath),
    ]),
  ];
  const destinations = new Map(
    affectedPaths.map((path) => [path, destinationPath(plan.fishDir, path)]),
  );

  for (const file of plan.installs) {
    const source = await Deno.stat(file.sourcePath);
    if (!source.isFile) throw new Error(`Plugin source is not a file: ${file.sourcePath}`);
  }

  const manifestBefore = await readOptional(plan.manifestPath);
  const backupDirectory = await Deno.makeTempDir({ prefix: 'tackle-rollback-' });
  const snapshots: FileSnapshot[] = [];
  try {
    for (const [index, path] of affectedPaths.entries()) {
      snapshots.push(
        await snapshotFile(
          destinations.get(path) as string,
          resolve(backupDirectory, String(index)),
        ),
      );
    }

    try {
      for (const path of plan.removals) {
        await removeIfPresent(destinations.get(path) as string);
        await dependencies.afterMutation?.();
      }
      for (const file of plan.installs) {
        const destination = destinations.get(file.relPath) as string;
        await ensureDir(dirname(destination));
        await Deno.copyFile(file.sourcePath, destination);
        await dependencies.afterMutation?.();
      }
      await persist(plan.manifestPath, plan.manifest);
    } catch (operationError) {
      const rollbackErrors: unknown[] = [];
      for (const snapshot of snapshots.toReversed()) {
        try {
          await restoreFile(snapshot);
        } catch (error) {
          rollbackErrors.push(error);
        }
      }
      try {
        if (manifestBefore === null) await removeIfPresent(plan.manifestPath);
        else await writeTextAtomically(plan.manifestPath, manifestBefore);
      } catch (error) {
        rollbackErrors.push(error);
      }
      if (rollbackErrors.length > 0) {
        throw new Error(
          `Plugin operation failed and rollback was incomplete: ${
            rollbackErrors.map(String).join('; ')
          }`,
          { cause: operationError },
        );
      }
      throw operationError;
    }
  } finally {
    await Deno.remove(backupDirectory, { recursive: true }).catch(() => {});
  }
}
