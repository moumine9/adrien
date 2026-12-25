import { symlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCheck } from '../src/check.ts';
import { CONFIG_FILE } from '../src/config.ts';
import { type Isolation, resolveContext } from '../src/context.ts';
import { loadLogView } from '../src/view.ts';
import { adrText, tmpDir, writeFiles } from './helpers/fixtures.ts';
import { commitAll, initRepo } from './helpers/git.ts';

const posixOnly = test.skipIf(process.platform === 'win32');
const isolation = (): Isolation => ({ home: tmpDir(), commonUrls: [], allowLocalLogs: true });

/** A committed log repo; `config` is appended to its config file. */
function logRepo(config = '', files: Record<string, string> = {}): string {
  const root = tmpDir();
  writeFiles(root, {
    [CONFIG_FILE]: `product: acme\n${config}`,
    'docs/adr/a.md': adrText({ id: 'ADR-0001', title: 'Ours', status: 'accepted' }),
    ...files,
  });
  initRepo(root);
  return root;
}

/** Adds a committed symbolic link to the repo. */
function link(root: string, at: string, target: string): void {
  symlinkSync(target, join(root, at));
  commitAll(root, 'link');
}

const open = (root: string, rules: Isolation = isolation()) =>
  resolveContext({ cwd: root, log: root, env: {}, isolation: rules });

const refusal = (text: string) =>
  expect.objectContaining({ code: 'CONFIG_INVALID', message: expect.stringContaining(text) });

test('an ordinary log, with links that stay inside its clone, is served', async () => {
  const root = logRepo('components:\n  web: { repo: ".", root: apps/web }\n');
  if (process.platform !== 'win32') link(root, 'alias', 'docs');
  await expect(open(root)).resolves.toMatchObject({ logRoot: root });
});

test.each([
  ['adr_dir: ../elsewhere\n', 'adr_dir'],
  ['adr_dir: /etc\n', 'adr_dir'],
  ['adr_dir: .git\n', 'adr_dir'],
  ['components:\n  web: { repo: ".", root: ../.. }\n', 'root of component web'],
  ["components:\n  web: { repo: '.', root: 'a\\..\\..' }\n", 'root of component web'],
  ["adr_dir: 'a\\..\\..'\n", 'adr_dir'],
  ['adr_dir: adrien.config.yaml\n', 'adr_dir'],
])('a config path that leaves the clone is refused: %s', async (config, named) => {
  await expect(open(logRepo(config))).rejects.toThrow(refusal(named));
});

// One folder name to a POSIX file system, two to whoever converts the backslash: both readings must stay inside.
posixOnly('an adr_dir that leaves the clone in one of its two readings is refused', async () => {
  await expect(open(logRepo("adr_dir: 'a\\b/../../victim'\n"))).rejects.toThrow(refusal('adr_dir'));
});

posixOnly.each([
  ['docs/adr/b.md', 'a file outside'],
  ['docs/more', 'a folder outside'],
  ['.adrien', 'the index folder'],
  [CONFIG_FILE, 'the config itself'],
])('a symbolic link at %s that leaves the clone is refused (%s)', async (at) => {
  const victim = logRepo();
  const root = tmpDir();
  writeFiles(root, { 'docs/adr/keep': '', ...(at === CONFIG_FILE ? {} : { [CONFIG_FILE]: 'product: acme\n' }) });
  initRepo(root);
  link(root, at, join(victim, at === CONFIG_FILE ? CONFIG_FILE : 'docs/adr'));
  await expect(open(root)).rejects.toThrow(refusal(at));
});

posixOnly('a link that points nowhere, or into the git folder, is refused', async () => {
  for (const target of ['/nowhere/at/all', '.git']) {
    const root = logRepo();
    link(root, 'odd', target);
    await expect(open(root)).rejects.toThrow(refusal('odd'));
  }
});

posixOnly('the same link is followed when self-hosted', async () => {
  const root = logRepo();
  link(root, 'out', logRepo());
  await expect(resolveContext({ cwd: root, log: root, env: {} })).resolves.toMatchObject({ logRoot: root });
});

test('a broken config of an isolated log is reported without the place of its clone on the server', async () => {
  const origin = logRepo('adr_dir: [\n');
  const rules = isolation();
  const url = pathToFileURL(origin).href;
  const error = await resolveContext({ cwd: tmpDir(), log: url, isolation: rules }).catch((e: Error) => e);
  expect(error).toMatchObject({ code: 'CONFIG_INVALID' });
  expect((error as Error).message).not.toContain(rules.home);
});

test('a stale anchor of an isolated log does not give the server path', async () => {
  const root = logRepo('components:\n  web: { repo: ".", root: apps }\n', {
    'apps/x.ts': '',
    'docs/adr/b.md': adrText({
      id: 'ADR-0002',
      title: 'Anchored',
      status: 'accepted',
      components: ['web'],
      code: ['web:src/**'],
    }),
  });
  const ctx = await open(root);
  const stale = (await runCheck(ctx, await loadLogView(ctx.logRoot, ctx.config))).find(
    (d) => d.code === 'stale-anchor',
  );
  expect(stale?.message).toContain('matches no file in apps');
  expect(stale?.message).not.toContain(relative('/', root));
});

test('a config that cannot be read, or is missing, is reported without the place of the clone', async () => {
  const folder = tmpDir();
  writeFiles(folder, { [`${CONFIG_FILE}/keep`]: '' });
  initRepo(folder);
  const empty = tmpDir();
  writeFiles(empty, { 'readme.md': '' });
  initRepo(empty);
  for (const [root, code] of [
    [folder, 'CONFIG_INVALID'],
    [empty, 'CONFIG_NOT_FOUND'],
  ] as const) {
    const error = await open(root).catch((e: Error) => e);
    expect(error).toMatchObject({ code });
    expect((error as Error).message).not.toContain(root);
  }
});

test('a component with no root is the repository itself, in a config and in a stale anchor', async () => {
  const root = logRepo('components:\n  web: { repo: "." }\n', {
    'docs/adr/b.md': adrText({
      id: 'ADR-0002',
      title: 'Anchored',
      status: 'accepted',
      components: ['web'],
      code: ['web:src/**'],
    }),
  });
  const ctx = await open(root);
  const stale = (await runCheck(ctx, await loadLogView(ctx.logRoot, ctx.config))).find(
    (d) => d.code === 'stale-anchor',
  );
  expect(stale?.message).toBe('Anchor "web:src/**" matches no file in the repository');
});

test('a log folder that is not in its clone is reported without the place of the clone', async () => {
  const root = logRepo();
  const error = await resolveContext({ cwd: root, log: join(root, 'gone'), env: {}, isolation: isolation() }).catch(
    (e: Error) => e,
  );
  expect(error).toMatchObject({ code: expect.stringMatching(/^CONFIG_/) });
  expect((error as Error).message).not.toContain(root);
});

test('a committed .adrien folder is refused, but the one Adrien makes is not', async () => {
  const committed = logRepo('', { 'sub/.adrien/index.db': 'not ours' });
  await expect(open(committed)).rejects.toThrow(refusal('.adrien'));
  const own = logRepo();
  writeFiles(own, { '.adrien/index.db': '' });
  await expect(open(own)).resolves.toMatchObject({ logRoot: own });
});

test('without the test-only allowance, a log is served from under the home of its organisation only', async () => {
  const rules: Isolation = { home: tmpDir(), commonUrls: [] };
  const outside = logRepo();
  const error = await open(outside, rules).catch((e: Error) => e);
  expect(error).toMatchObject({ code: 'CONFIG_INVALID' });
  expect((error as Error).message).not.toContain(outside);
  const inside = join(rules.home, 'clone');
  writeFiles(inside, { [CONFIG_FILE]: 'product: acme\n' });
  initRepo(inside);
  await expect(open(inside, rules)).resolves.toMatchObject({ config: { product: 'acme' } });
});
