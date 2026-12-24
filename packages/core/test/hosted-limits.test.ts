import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFIG_FILE } from '../src/config.ts';
import { assertNoCommittedState } from '../src/confine.ts';
import { ensureCachedClone, type Isolation, resolveContext, syncCachedClone } from '../src/context.ts';
import { gitWithin, listFiles, readTreeAtRef } from '../src/git.ts';
import { assertWithin, HOSTED_LIMITS } from '../src/limits.ts';
import { modifiedAtById } from '../src/modified.ts';
import { viewOf } from '../src/view.ts';
import { adrText, tmpDir, writeFiles } from './helpers/fixtures.ts';
import { commitAll, git, initRepo } from './helpers/git.ts';

const isolation = (rules: Partial<Isolation> = {}): Isolation => ({
  home: tmpDir(),
  commonUrls: [],
  allowLocalLogs: true,
  ...rules,
});
/** The id of the empty blob. */
const EMPTY = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';
const BIG = 'a'.repeat(HOSTED_LIMITS.file + 1);

function logRepo(files: Record<string, string> = {}): string {
  const root = tmpDir();
  writeFiles(root, {
    [CONFIG_FILE]: 'product: acme\n',
    'docs/adr/a.md': adrText({ id: 'ADR-0001', title: 'Ours', status: 'accepted' }),
    ...files,
  });
  initRepo(root);
  return root;
}

const view = async (root: string, rules?: Isolation) =>
  viewOf(await resolveContext({ cwd: root, log: root, env: {}, isolation: rules }));

test('a file that is too large is refused for an organisation, and read when self-hosted', async () => {
  const root = logRepo({ 'docs/adr/big.md': BIG });
  await expect(view(root, isolation())).rejects.toThrow('docs/adr/big.md is over 1 MB');
  expect((await view(root)).base).toHaveLength(1);
});

test('a file that is too large only on the default branch is refused too', async () => {
  const root = logRepo({ 'docs/adr/big.md': BIG });
  git(root, 'checkout', '-q', '-b', 'topic');
  git(root, 'rm', '-q', 'docs/adr/big.md');
  commitAll(root, 'smaller');
  await expect(view(root, isolation())).rejects.toThrow('docs/adr/big.md is over 1 MB');
});

test('a config that is too large is refused before it is read', async () => {
  const root = logRepo({ [CONFIG_FILE]: `product: acme\n#${BIG}` });
  await expect(view(root, isolation())).rejects.toThrow(`${CONFIG_FILE} is over 1 MB`);
});

test('many files that are too large together are refused', () => {
  const files = Array.from({ length: 33 }, (_, i) => ({ path: `${i}.md`, size: HOSTED_LIMITS.file }));
  expect(() => assertWithin(files, HOSTED_LIMITS)).toThrow('over 32 MB together');
  expect(() => assertWithin(files.slice(1), HOSTED_LIMITS)).not.toThrow();
  expect(() => assertWithin(files)).not.toThrow();
});

test('a list of files that is too long is refused, not taken for an empty log', async () => {
  const root = logRepo();
  const read = readTreeAtRef(root, 'main', 'docs/adr', '.md', { ...HOSTED_LIMITS, listing: 10 });
  await expect(read).rejects.toThrow('too many files');
});

/** A server that accepts and never answers; `open` counts the connections still held. */
async function silentServer() {
  vi.stubEnv('NO_PROXY', '127.0.0.1');
  vi.stubEnv('no_proxy', '127.0.0.1');
  onTestFinished(() => void vi.unstubAllEnvs());
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    socket.resume();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  onTestFinished(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return { url: `https://127.0.0.1:${(server.address() as AddressInfo).port}/acme/log`, sockets };
}

test('a clone from a server that never answers is stopped, git included, and leaves nothing', async () => {
  const { url, sockets } = await silentServer();
  const rules = isolation({ gitTimeoutMs: 5000 });
  const clone = ensureCachedClone(url, rules.home, rules);
  await Promise.all([
    expect(clone).rejects.toThrow('Could not clone'),
    vi.waitFor(() => expect(sockets.size).toBe(1), { timeout: 4800 }),
  ]);
  await vi.waitFor(() => expect(sockets.size).toBe(0), { timeout: 3000 });
  expect(readdirSync(join(rules.home, 'cache'))).toEqual([]);
}, 20_000);

test('requests for one log share its clone, and what an interrupted clone left is not taken for it', async () => {
  const rules = isolation();
  const url = pathToFileURL(logRepo()).href;
  const dir = await ensureCachedClone(url, rules.home, rules);
  const again = isolation();
  const target = join(again.home, 'cache', dir.slice(join(rules.home, 'cache').length + 1));
  mkdirSync(join(`${target}.dead.part`, '.git'), { recursive: true });
  const both = await Promise.all([1, 2].map(() => ensureCachedClone(url, again.home, again)));
  expect(both).toEqual([target, target]);
  expect(existsSync(join(target, CONFIG_FILE))).toBe(true);
  expect(readdirSync(join(again.home, 'cache'))).toHaveLength(2);
  await expect(syncCachedClone(target, again)).resolves.toBeUndefined();
});

test('a clone that cannot take its place is an error, unless another one is there', async () => {
  const rules = isolation();
  const url = pathToFileURL(logRepo()).href;
  const dir = await ensureCachedClone(url, rules.home, rules);
  const other = isolation();
  const target = join(other.home, 'cache', dir.slice(join(rules.home, 'cache').length + 1));
  // Not a clone, and not empty: nothing may be renamed over it.
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, 'taken'), '');
  await expect(ensureCachedClone(url, other.home, other)).rejects.toThrow();
  // Named two ways, one place is cloned twice at once, as two processes would.
  const link = join(tmpDir(), 'home');
  const third = isolation();
  symlinkSync(third.home, link, 'junction');
  await Promise.all([third.home, link].map((home) => ensureCachedClone(url, home, third)));
  expect(readdirSync(join(third.home, 'cache'))).toHaveLength(1);
});

test.skipIf(process.platform === 'win32')('git is stopped on Windows even where taskkill is missing', async () => {
  const { url } = await silentServer();
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  onTestFinished(() => platform.mockRestore());
  const args = ['clone', '--quiet', url, join(tmpDir(), 'clone')];
  await expect(gitWithin(tmpDir(), args, process.env, 300)).resolves.toBe(false);
});

test('what is not a file has no size, and does not count', async () => {
  const root = logRepo();
  git(root, 'update-index', '--add', '--cacheinfo', '160000', '1'.repeat(40), 'docs/adr/linked.md');
  git(root, 'commit', '-qm', 'gitlink');
  const files = await readTreeAtRef(root, 'main', 'docs/adr', '.md', HOSTED_LIMITS);
  expect(files.map((f) => f.path)).toEqual(['docs/adr/a.md']);
});

test.skipIf(process.platform === 'win32')('a git that does not listen is made to stop', async () => {
  const cwd = tmpDir();
  const deaf = ['-c', "alias.deaf=!trap '' TERM; while :; do sleep 0.1; done", 'deaf'];
  await expect(gitWithin(cwd, deaf, process.env, 200, 300)).resolves.toBe(false);
});

test('a list or a history too long to read is refused or left out, never read as empty', async () => {
  const root = logRepo();
  const tight = { ...HOSTED_LIMITS, listing: 10 };
  await expect(listFiles(root, '', tight)).rejects.toThrow('too many files');
  const log = await view(root, isolation());
  expect((await modifiedAtById(root, log, undefined, tight)).get('ADR-0001')).toBeNull();
  expect((await modifiedAtById(root, log, undefined, HOSTED_LIMITS)).get('ADR-0001')).toMatch(/^2/);
});

test('an .adrien folder with a list too long to read is still found', async () => {
  const root = logRepo();
  const names = Array.from({ length: 5500 }, (_, i) => `100644 ${EMPTY} 0\t.adrien/${'n'.repeat(190)}${i}\n`);
  execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: '' });
  execFileSync('git', ['update-index', '--index-info'], { cwd: root, input: names.join('') });
  await expect(assertNoCommittedState(root)).rejects.toThrow('.adrien folder');
});

test('a config too large on the default branch is refused, not replaced by the one of this checkout', async () => {
  const root = logRepo({ [CONFIG_FILE]: `product: acme\n#${BIG}` });
  git(root, 'checkout', '-q', '-b', 'topic');
  writeFiles(root, { [CONFIG_FILE]: 'product: acme\nadr_dir: elsewhere\n' });
  commitAll(root, 'smaller, and moved');
  await expect(view(root, isolation())).rejects.toThrow(`${CONFIG_FILE} is over 1 MB`);
});

test.skipIf(process.platform === 'win32')('a helper that does not listen does not outlive its git', async () => {
  const cwd = tmpDir();
  const helper = `sh -c "trap '' TERM; while :; do echo beat >> beats; sleep 0.05; done"`;
  const args = ['-c', `alias.slow=!${helper} & sleep 30`, 'slow'];
  await expect(gitWithin(cwd, args, process.env, 500)).resolves.toBe(false);
  // A stopped process may stay listed until its parent asks after it, so what it does is watched instead.
  const beats = () => readFileSync(join(cwd, 'beats'), 'utf8').length;
  const before = beats();
  expect(before).toBeGreaterThan(0);
  await new Promise((done) => setTimeout(done, 500));
  expect(beats()).toBe(before);
});

test('a git that cannot start is a failure', async () => {
  await expect(gitWithin(join(tmpDir(), 'gone'), ['version'], process.env, 1000)).resolves.toBe(false);
});
