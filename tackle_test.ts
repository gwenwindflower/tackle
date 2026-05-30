import { assert, assertEquals, assertFalse } from '@std/assert';
import { findConflicts, isValidRepo, type Manifest, shortSha } from './tackle.ts';

Deno.test('isValidRepo accepts user/repo', () => {
  assert(isValidRepo('jorgebucaran/autopair.fish'));
  assert(isValidRepo('patrickf1/fzf.fish'));
  assert(isValidRepo('nickeb96/puffer-fish'));
  assert(isValidRepo('foo_bar/baz-qux'));
});

Deno.test('isValidRepo rejects bad shapes', () => {
  assertFalse(isValidRepo(''));
  assertFalse(isValidRepo('nouser'));
  assertFalse(isValidRepo('a/b/c'));
  assertFalse(isValidRepo('has space/repo'));
  assertFalse(isValidRepo('/repo'));
  assertFalse(isValidRepo('user/'));
});

Deno.test('shortSha truncates to 7 chars', () => {
  assertEquals(shortSha('0069dbbe06cc05482bfb13063b4b4eac26318992'), '0069dbb');
  assertEquals(shortSha('abc'), 'abc');
});

Deno.test('findConflicts ignores same-repo files', () => {
  const manifest: Manifest = {
    updated: '2026-05-30T00:00:00.000Z',
    plugins: [
      { repo: 'a/x', sha: '0'.repeat(40), files: ['functions/foo.fish'] },
    ],
  };
  const conflicts = findConflicts('a/x', ['functions/foo.fish'], manifest);
  assertEquals(conflicts, []);
});

Deno.test('findConflicts surfaces cross-plugin file ownership', () => {
  const manifest: Manifest = {
    updated: '2026-05-30T00:00:00.000Z',
    plugins: [
      { repo: 'a/x', sha: '0'.repeat(40), files: ['conf.d/git.fish'] },
    ],
  };
  const conflicts = findConflicts(
    'b/y',
    ['conf.d/git.fish', 'functions/new.fish'],
    manifest,
  );
  assertEquals(conflicts, [{ file: 'conf.d/git.fish', owner: 'a/x' }]);
});
