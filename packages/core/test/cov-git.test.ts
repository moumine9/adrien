import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { changedFiles, gitToplevel, listFiles, readFileAtRef, readTreeAtRef } from '../src/git.ts';
import { HOSTED_LIMITS } from '../src/limits.ts';
import { tmpDir, writeFiles } from './helpers/fixtures.ts';
import { commitAll, git, initRepo } from './helpers/git.ts';

test('missing directories and plain directories have distinct listing behavior', async () => {
  const root = tmpDir();
  expect(await gitToplevel(join(root, 'missing'))).toBeNull();
  expect(await listFiles(root, 'missing')).toEqual([]);
  writeFiles(root, { 'src/lib/a': '', 'src/.git/config': '', 'src/node_modules/pkg/file': '' });
  expect(await listFiles(root, 'src')).toEqual(['lib/a']);
});

test('git lists untracked files but only reads committed blobs at a ref', async () => {
  const root = tmpDir();
  writeFiles(root, { 'tracked.txt': 'café', '.gitignore': 'ignored.txt\n' });
  initRepo(root);
  git(
    root,
    'update-index',
    '--add',
    '--cacheinfo',
    '160000',
    '1'.repeat(git(root, 'rev-parse', 'HEAD').length),
    'linked',
  );
  git(root, 'commit', '-qm', 'record gitlink');
  writeFiles(root, { 'ignored.txt': '', 'new.txt': '' });
  expect(await listFiles(root)).toContain('new.txt');
  expect(await listFiles(root)).not.toContain('ignored.txt');
  expect(await readTreeAtRef(root, 'HEAD', '')).toEqual([
    { path: '.gitignore', text: 'ignored.txt\n' },
    { path: 'tracked.txt', text: 'café' },
  ]);
});

test('propagates a nonzero exit after the tree listing succeeds', async () => {
  const root = tmpDir();
  writeFiles(root, { 'record.txt': 'decision' });
  initRepo(root);
  const blob = git(root, 'rev-parse', 'HEAD:record.txt');
  // Listing names does not load blobs; resolving this blob follows a replacement cycle.
  git(root, 'update-ref', `refs/replace/${blob}`, blob);
  await expect(readTreeAtRef(root, 'HEAD', '')).rejects.toThrow('git cat-file exited');
});

test('a ref that starts with a dash is read as a ref, never as an option to git', async () => {
  const root = tmpDir();
  // A root file named `--` shows whether a `--` after --end-of-options would be taken as a path to list.
  writeFiles(root, { 'docs/decisions/ADR-0001.md': 'decision\n', '--': 'not a path to list\n' });
  initRepo(root);
  git(root, 'update-ref', 'refs/heads/-dash', 'HEAD');
  expect(await readFileAtRef(root, '-dash', 'docs/decisions/ADR-0001.md')).toBe('decision\n');
  expect(await readFileAtRef(root, '-dash', 'docs/decisions/missing.md')).toBeNull();
  // The limits of a hosted log ask git for sizes, in calls of their own.
  expect(await readFileAtRef(root, '-dash', 'docs/decisions/ADR-0001.md', HOSTED_LIMITS)).toBe('decision\n');
  await expect(
    readFileAtRef(root, '-dash', 'docs/decisions/ADR-0001.md', { ...HOSTED_LIMITS, file: 1 }),
  ).rejects.toThrow('is over');
  expect(await readTreeAtRef(root, '-dash', 'docs/decisions', '', HOSTED_LIMITS)).toHaveLength(1);
  expect(await readTreeAtRef(root, '-dash', 'docs/decisions')).toEqual([
    { path: 'docs/decisions/ADR-0001.md', text: 'decision\n' },
  ]);
});

test('a tracked directory replaced by a file is listed without its old paths, and does not throw', async () => {
  const root = tmpDir();
  writeFiles(root, { 'src/old.ts': 'export {};\n' });
  initRepo(root);
  rmSync(join(root, 'src'), { recursive: true });
  writeFiles(root, { src: 'now a file\n' });
  // `git ls-files` still reports src/old.ts: lstat on it fails with ENOTDIR, which means the path is gone.
  expect(await listFiles(root)).toEqual(['src']);
});

test('changedFiles lists what a range changes, relative to the repo top; null for a bad ref; [] when nothing changed', async () => {
  const root = tmpDir();
  writeFiles(root, { 'src/a.ts': 'a\n', 'src/gone.ts': 'g\n' });
  initRepo(root);
  git(root, 'checkout', '-q', '-b', 'feature');
  writeFiles(root, { 'src/a.ts': 'changed\n', 'src/new.ts': 'n\n' });
  rmSync(join(root, 'src/gone.ts'));
  commitAll(root, 'change');
  expect(await changedFiles(root, 'main', 'HEAD')).toEqual(['src/a.ts', 'src/gone.ts', 'src/new.ts']);
  expect(await changedFiles(root, 'no-such-ref', 'HEAD')).toBeNull();
  expect(await changedFiles(root, 'HEAD', 'HEAD')).toEqual([]);
});

test('changedFiles lists both sides of a rename, so moving a file out of a governed place is still seen', async () => {
  const root = tmpDir();
  writeFiles(root, { 'billing/src/store.ts': 'export const store = 1;\n' });
  initRepo(root);
  git(root, 'checkout', '-q', '-b', 'feature');
  git(root, 'mv', 'billing/src/store.ts', 'misc.ts');
  commitAll(root, 'move');
  expect(await changedFiles(root, 'main', 'HEAD')).toEqual(['billing/src/store.ts', 'misc.ts']);
});

test('changedFiles lists a file that changes type, such as a regular file replaced by a symlink', async () => {
  const root = tmpDir();
  writeFiles(root, { 'src/a.ts': 'export const a = 1;\n' });
  initRepo(root);
  git(root, 'checkout', '-q', '-b', 'feature');
  // A symlink entry made with git's plumbing, so the test needs no symlink permission (Windows may refuse one).
  writeFiles(root, { '.link-target': 'elsewhere.ts' });
  const blob = git(root, 'hash-object', '-w', '.link-target').trim();
  rmSync(join(root, '.link-target'));
  git(root, 'update-index', '--add', '--cacheinfo', `120000,${blob},src/a.ts`);
  git(root, 'commit', '-q', '-m', 'type change');
  expect(await changedFiles(root, 'main', 'HEAD')).toEqual(['src/a.ts']);
});
