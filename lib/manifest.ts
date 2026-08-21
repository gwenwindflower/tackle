import { ensureDir } from '@std/fs';
import { basename, dirname } from '@std/path';
import { parse as parseYaml, stringify as stringifyYaml } from '@std/yaml';

export interface PluginEntry {
  repo: string;
  sha: string;
  files: string[];
}

export interface Manifest {
  updated: string;
  plugins: PluginEntry[];
}

const INITIAL_UPDATED = new Date(0).toISOString();
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const FILE_EXTENSIONS = new Map([
  ['functions', '.fish'],
  ['completions', '.fish'],
  ['conf.d', '.fish'],
  ['themes', '.theme'],
]);

export function emptyManifest(): Manifest {
  return { updated: INITIAL_UPDATED, plugins: [] };
}

export function isValidRepo(repo: string): boolean {
  return REPOSITORY_PATTERN.test(repo);
}

export function validateManagedPath(path: string, field: string): void {
  if (path.includes('\\')) {
    throw new Error(`${field} must use forward slashes`);
  }

  const parts = path.split('/');
  const directory = parts[0];
  const extension = FILE_EXTENSIONS.get(directory);
  if (!extension) {
    throw new Error(`${field} must start with a supported plugin directory`);
  }
  if (parts.length !== 2 || !parts[1]) {
    throw new Error(`${field} must name a file directly inside ${directory}`);
  }
  if (!parts[1].endsWith(extension)) {
    throw new Error(`${field} in ${directory} must end with ${extension}`);
  }
}

function fail(path: string, message: string): never {
  throw new Error(`Invalid manifest ${path}: ${message}`);
}

export function parseManifest(text: string, path: string): Manifest {
  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch (error) {
    fail(path, `YAML could not be parsed: ${error instanceof Error ? error.message : error}`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail(path, 'the document must be a mapping');
  }

  const data = parsed as Record<string, unknown>;
  if (!Array.isArray(data.plugins)) {
    fail(path, 'plugins must be a list');
  }

  const updated = data.updated instanceof Date
    ? data.updated.toISOString()
    : typeof data.updated === 'string' && !Number.isNaN(Date.parse(data.updated))
    ? new Date(data.updated).toISOString()
    : fail(path, 'updated must be an ISO-8601 timestamp');

  const repositories = new Map<string, number>();
  const owners = new Map<string, string>();
  const plugins = data.plugins.map((value, pluginIndex): PluginEntry => {
    const prefix = `plugins[${pluginIndex}]`;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      fail(path, `${prefix} must be a mapping`);
    }
    const plugin = value as Record<string, unknown>;
    if (typeof plugin.repo !== 'string' || !isValidRepo(plugin.repo)) {
      fail(path, `${prefix}.repo must use <owner>/<repository>`);
    }
    const priorRepo = repositories.get(plugin.repo);
    if (priorRepo !== undefined) {
      fail(path, `${prefix}.repo duplicates plugins[${priorRepo}].repo`);
    }
    repositories.set(plugin.repo, pluginIndex);

    if (typeof plugin.sha !== 'string' || !SHA_PATTERN.test(plugin.sha)) {
      fail(path, `${prefix}.sha must be a 40-character lowercase Git SHA`);
    }
    if (!Array.isArray(plugin.files)) {
      fail(path, `${prefix}.files must be a list`);
    }

    const files = plugin.files.map((file, fileIndex) => {
      const field = `${prefix}.files[${fileIndex}]`;
      if (typeof file !== 'string') fail(path, `${field} must be a string`);
      try {
        validateManagedPath(file, field);
      } catch (error) {
        fail(path, error instanceof Error ? error.message : String(error));
      }
      const owner = owners.get(file);
      if (owner) fail(path, `${field} is already owned by ${owner}`);
      owners.set(file, plugin.repo as string);
      return file;
    });

    return { repo: plugin.repo, sha: plugin.sha, files: files.sort() };
  });

  return { updated, plugins };
}

export async function loadManifest(path: string): Promise<Manifest> {
  try {
    return parseManifest(await Deno.readTextFile(path), path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return emptyManifest();
    throw error;
  }
}

export async function saveManifest(path: string, manifest: Manifest): Promise<void> {
  const serialized: Manifest = {
    updated: new Date().toISOString(),
    plugins: manifest.plugins
      .map((plugin) => ({ ...plugin, files: [...plugin.files].sort() }))
      .sort((left, right) => left.repo.localeCompare(right.repo)),
  };
  const yaml = stringifyYaml(serialized as unknown as Record<string, unknown>, { lineWidth: 100 });

  await ensureDir(dirname(path));
  const temporary = await Deno.makeTempFile({
    dir: dirname(path),
    prefix: `.${basename(path)}.`,
    suffix: '.tmp',
  });
  try {
    await Deno.writeTextFile(temporary, yaml);
    await Deno.rename(temporary, path);
    manifest.updated = serialized.updated;
    manifest.plugins = serialized.plugins;
  } finally {
    await Deno.remove(temporary).catch((error) => {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    });
  }
}
