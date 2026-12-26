import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { readCommon } from '../src/common.ts';
import { CONFIG_FILE } from '../src/config.ts';
import { resolveContext } from '../src/context.ts';
import { assertSafeGit, git, gitToplevel, readTreeAtRef } from '../src/git.ts';
import { tmpDir, writeFiles } from './helpers/fixtures.ts';
import { initRepo } from './helpers/git.ts';

/** A repo that commits a folder shaped like a git directory, whose config asks git to run a command. */
function repoWithEmbeddedGitDir(marker: string): string {
  const root = tmpDir();
  const command = `touch '${marker.replace(/\\/g, '/')}'`;
  writeFiles(root, {
    [CONFIG_FILE]: 'product: acme\ncommon: ./inner\n',
    [`inner/${CONFIG_FILE}`]: 'product: inner\n',
    'inner/HEAD': 'ref: refs/heads/main\n',
    'inner/config': `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = "${command}"\n`,
    'inner/objects/keep': '',
    'inner/refs/keep': '',
  });
  initRepo(root);
  return root;
}

test('git never treats a committed folder as a repository of its own', async () => {
  const marker = join(tmpDir(), 'ran');
  const inner = join(repoWithEmbeddedGitDir(marker), 'inner');
  expect(await gitToplevel(inner)).toBeNull();
  expect(await git(inner, ['status'])).toBeNull();
  await expect(readTreeAtRef(inner, 'main', '.')).resolves.toEqual([]);
  expect(existsSync(marker)).toBe(false);
});

test('reading a common log in such a folder runs nothing from it', async () => {
  const marker = join(tmpDir(), 'ran');
  const root = repoWithEmbeddedGitDir(marker);
  await readCommon(await resolveContext({ cwd: root, env: {} }));
  expect(existsSync(marker)).toBe(false);
});

test.each([
  ['git version 2.37.9', false],
  ['git version 1.99.0', false],
  ['no version', false],
  [null, false],
  ['git version 2.38.0', true],
  ['git version 2.45.1.windows.1', true],
  ['git version 3.0.0', true],
])('a server that needs the hardening accepts "%s": %s', async (printed, accepted) => {
  const check = assertSafeGit(async () => printed);
  if (accepted) await expect(check).resolves.toBeUndefined();
  else await expect(check).rejects.toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
});

test('the git these tests run with is recent enough', async () => {
  await expect(assertSafeGit()).resolves.toBeUndefined();
});

test.runIf(process.platform === 'win32')('a committed git.exe is never run in place of git', async () => {
  const root = tmpDir();
  // Any other program will do: this one does not answer as git does.
  copyFileSync(process.execPath, join(root, 'git.exe'));
  const version = () => spawnSync('git', ['--version'], { cwd: root, encoding: 'utf8' }).stdout;
  expect(version()).toMatch(/^git version/);
  expect(await git(root, ['--version'])).toMatch(/^git version/);
  // Without the setting, Windows runs the committed one: this is what it is for.
  const set = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  try {
    expect(version().trim()).toBe(process.version);
  } finally {
    process.env.NoDefaultCurrentDirectoryInExePath = set;
  }
});
