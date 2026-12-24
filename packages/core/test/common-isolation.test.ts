import { symlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { commonCloneDir, readCommon } from '../src/common.ts';
import { CONFIG_FILE } from '../src/config.ts';
import { checkoutPathsOf, ensureCachedClone, type Isolation, resolveContext } from '../src/context.ts';
import { resolveWorkspaces } from '../src/workspaces.ts';
import { adrText, tmpDir, writeFiles } from './helpers/fixtures.ts';
import { commitAll, initRepo } from './helpers/git.ts';

const REFUSED = 'it is not a log of this organisation that can be read';

/** A git repo holding a log at `sub`, with one accepted ADR; returns the repo root. */
function logRepo(product: string, options: { common?: string; sub?: string; root?: string } = {}): string {
  const root = options.root ?? tmpDir();
  const sub = options.sub ?? '.';
  writeFiles(join(root, sub), {
    [CONFIG_FILE]: `product: ${product}\n${options.common === undefined ? '' : `common: ${JSON.stringify(options.common)}\n`}`,
    'docs/adr/a.md': adrText({ id: 'ADR-0001', title: `Secret of ${product}`, status: 'accepted' }),
  });
  if (options.root) commitAll(root, product);
  else initRepo(root);
  return root;
}

const url = (dir: string) => pathToFileURL(dir).href;
const isolation = (commonUrls: string[] = []): Isolation => ({ home: tmpDir(), commonUrls, allowLocalLogs: true });

/** The result of reading the common log of the log at `log`, resolved for one organisation. */
async function commonOf(log: string, rules: Isolation) {
  const ctx = await resolveContext({ cwd: log, log, env: {}, isolation: rules });
  return readCommon(ctx);
}

const refused = (location: string) => ({ unreadable: { kind: 'unreachable', location, message: REFUSED } });

test("a URL that is not one of the organisation's logs is refused and never cloned, even when another clone exists", async () => {
  const victim = url(logRepo('victim'));
  const shared = tmpDir();
  await ensureCachedClone(victim, shared);
  const rules = isolation();
  const ctx = await resolveContext({
    cwd: tmpDir(),
    log: logRepo('attacker', { common: victim }),
    env: { ADRIEN_HOME: shared },
    isolation: rules,
  });
  expect(await readCommon(ctx)).toEqual(refused(victim));
  expect(await commonCloneDir(ctx)).toBeNull();
});

test("one of the organisation's URLs is read, from a clone under the organisation's own home", async () => {
  const shared = url(logRepo('shared'));
  const rules = isolation([shared]);
  const result = await commonOf(logRepo('acme', { common: shared }), rules);
  const common = result && 'common' in result ? result.common : null;
  expect(common?.name).toBe('shared');
  expect(relative(rules.home, common?.ctx.logRoot ?? '').startsWith('cache')).toBe(true);
  const ctx = await resolveContext({ cwd: tmpDir(), log: logRepo('b', { common: shared }), isolation: rules });
  expect(await commonCloneDir(ctx)).toBe(common?.ctx.logRoot);
});

test('a relative path inside the same clone is read', async () => {
  const root = logRepo('shared', { sub: 'common' });
  logRepo('acme', { common: '../common', sub: 'acme', root });
  const result = await commonOf(join(root, 'acme'), isolation());
  expect(result && 'common' in result ? result.common.name : result).toBe('shared');
});

test('a path out of the clone is refused with the same answer whether or not it exists', async () => {
  const victim = logRepo('victim');
  for (const common of [victim, '../nowhere']) {
    expect(await commonOf(logRepo('attacker', { common }), isolation())).toEqual(refused(common));
  }
});

test('a log that is not in git may not reach outside its own folder', async () => {
  const parent = tmpDir();
  writeFiles(parent, {
    [`a/${CONFIG_FILE}`]: 'product: a\ncommon: ../b\n',
    [`b/${CONFIG_FILE}`]: 'product: b\n',
  });
  expect(await commonOf(join(parent, 'a'), isolation())).toEqual(refused('../b'));
});

test.skipIf(process.platform === 'win32')('a symbolic link cannot lead a common path out of the clone', async () => {
  const victim = logRepo('victim');
  const attacker = logRepo('attacker', { common: './link' });
  symlinkSync(victim, join(attacker, 'link'));
  // The log that holds such a link is not served at all (see confine.test.ts).
  await expect(commonOf(attacker, isolation())).rejects.toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
});

test('a failure to read an allowed common log says nothing more than a refusal', async () => {
  const root = logRepo('acme', { common: './missing' });
  expect(await commonOf(root, isolation())).toEqual(refused('./missing'));
});

test('an allowed common log that was read but cannot serve still says why', async () => {
  const unnamed = url(logRepo('"!!!"'));
  const result = await commonOf(logRepo('acme', { common: unnamed }), isolation([unnamed]));
  expect(result).toEqual({
    unreadable: { kind: 'invalid', location: unnamed, message: expect.stringContaining('workspace') },
  });
});

test("workspaces are resolved under the organisation's own home and rules", async () => {
  const rules = isolation();
  const { all } = await resolveWorkspaces({
    cwd: tmpDir(),
    specs: [{ log: url(logRepo('acme')) }],
    env: {},
    isolation: rules,
  });
  expect(all[0]?.ctx.isolation).toBe(rules);
  expect(relative(rules.home, all[0]?.ctx.logRoot ?? '').startsWith('cache')).toBe(true);
});

test('an organisation with no workspace gets none, never the log found from the server folder', async () => {
  const cwd = logRepo('victim');
  const { all } = await resolveWorkspaces({ cwd, specs: [], env: {}, isolation: isolation() });
  expect(all).toEqual([]);
  await expect(resolveContext({ cwd, env: {}, isolation: isolation() })).rejects.toThrow(
    expect.objectContaining({ code: 'CONFIG_NOT_FOUND' }),
  );
});

test("an isolated context never reads the server's own checkouts", async () => {
  const log = logRepo('acme');
  const env = { ADRIEN_REPOS: 'web=/srv/other', ADRIEN_HOME: tmpDir() };
  const ctx = await resolveContext({ cwd: log, log, env, isolation: isolation() });
  expect(checkoutPathsOf(ctx)).toEqual({});
  expect(checkoutPathsOf(await resolveContext({ cwd: log, log, env }))).toEqual({ web: '/srv/other' });
});

test('a common clone that cannot be made is no directory, not a raw error', async () => {
  const missing = url(join(tmpDir(), 'gone'));
  const root = logRepo('acme', { common: missing });
  const ctx = await resolveContext({ cwd: root, log: root, env: {}, isolation: isolation([missing]) });
  await expect(commonCloneDir(ctx)).resolves.toBeNull();
});

test("an isolated context has no code repository, so nothing around the server's folder is read", async () => {
  const log = logRepo('acme');
  const server = tmpDir();
  writeFiles(server, { '.adrien.yaml': 'log: [not valid' });
  initRepo(server);
  for (const cwd of [server, log]) {
    const ctx = await resolveContext({ cwd, log, env: {}, isolation: isolation() });
    expect(ctx.codeRepo).toBeNull();
  }
});
