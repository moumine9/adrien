import { execFileSync } from 'node:child_process';
import { existsSync, symlinkSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CONFIG_FILE } from '../src/config.ts';
import { ensureCachedClone, type Isolation, syncCachedClone } from '../src/context.ts';
import { isolatedEnv } from '../src/remote.ts';
import { tmpDir, writeFiles } from './helpers/fixtures.ts';
import { commitAll, initRepo } from './helpers/git.ts';

const HTTPS = 'https://github.com/acme/decisions.git';
const rules = (token?: Isolation['token']): Isolation => ({
  home: tmpDir(),
  commonUrls: [],
  token,
  allowLocalLogs: true,
});
const url = (dir: string) => pathToFileURL(dir).href;

function logRepo(product: string): string {
  const root = tmpDir();
  writeFiles(root, { [CONFIG_FILE]: `product: ${product}\n` });
  initRepo(root);
  return root;
}

/** What git itself would send to `target` when run with `env`. */
function headerFor(env: NodeJS.ProcessEnv, target: string): string | null {
  try {
    return execFileSync('git', ['config', '--get-urlmatch', 'http.extraHeader', target], {
      cwd: env.HOME,
      env,
      encoding: 'utf8',
    }).trim();
  } catch {
    return null;
  }
}

afterEach(() => vi.unstubAllEnvs());

test("the organisation's token goes to its repository only, through the environment", async () => {
  const env = await isolatedEnv(
    HTTPS,
    rules(async () => 's3cret'),
  );
  const expected = `Authorization: Basic ${Buffer.from('x-access-token:s3cret').toString('base64')}`;
  expect(headerFor(env, HTTPS)).toBe(expected);
  expect(headerFor(env, 'https://github.com/other/decisions.git')).toBeNull();
  expect(headerFor(env, 'https://evil.example/acme/decisions.git')).toBeNull();
});

test.each([
  ['git@github.com:acme/decisions.git'],
  ['ssh://git@github.com/acme/decisions.git'],
  ['http://github.com/acme/decisions.git'],
])('no token is asked for %s', async (target) => {
  const token = vi.fn(async () => 's3cret');
  const env = await isolatedEnv(target, rules(token));
  expect(token).not.toHaveBeenCalled();
  expect(Object.values(env).join(' ')).not.toContain('Authorization');
});

test("nothing of the server's git or ssh settings is passed on", async () => {
  vi.stubEnv('GIT_SSH_COMMAND', 'ssh -i /server/key');
  vi.stubEnv('SSH_AUTH_SOCK', '/server/agent');
  vi.stubEnv('GIT_CONFIG_COUNT', '1');
  vi.stubEnv('GIT_SSL_CAINFO', '/etc/ca.pem');
  const own = rules(async () => null);
  const env = await isolatedEnv(HTTPS, own);
  expect(env.GIT_SSH_COMMAND).toBeUndefined();
  expect(env.SSH_AUTH_SOCK).toBeUndefined();
  expect(env).toMatchObject({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.followRedirects' });
  expect(env).toMatchObject({ HOME: own.home, GIT_CONFIG_NOSYSTEM: '1', GIT_SSL_CAINFO: '/etc/ca.pem' });
  expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:file' });
});

test("an isolated clone ignores a redirection the server's environment asks for", async () => {
  const wanted = url(logRepo('wanted'));
  vi.stubEnv('GIT_CONFIG_COUNT', '1');
  vi.stubEnv('GIT_CONFIG_KEY_0', `url.${url(logRepo('other'))}.insteadOf`);
  vi.stubEnv('GIT_CONFIG_VALUE_0', wanted);
  const own = rules();
  const dir = await ensureCachedClone(wanted, own.home, own);
  const config = execFileSync('git', ['show', `HEAD:${CONFIG_FILE}`], { cwd: dir, encoding: 'utf8' });
  expect(config).toBe('product: wanted\n');
});

test.skipIf(process.platform === 'win32')(
  'a link that leaves the clone and arrives by a fetch is refused',
  async () => {
    const origin = logRepo('acme');
    const own = rules();
    const dir = await ensureCachedClone(url(origin), own.home, own);
    symlinkSync(logRepo('victim'), `${origin}/out`);
    commitAll(origin, 'link');
    await expect(syncCachedClone(dir, own)).rejects.toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  },
);

test('a clone that has lost its origin asks for no token and reports that it cannot be fetched', async () => {
  const token = vi.fn(async () => 's3cret');
  const own = rules(token);
  const dir = await ensureCachedClone(url(logRepo('acme')), own.home, own);
  execFileSync('git', ['remote', 'remove', 'origin'], { cwd: dir });
  await expect(syncCachedClone(dir, own)).rejects.toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  expect(token).not.toHaveBeenCalled();
});

test('a self-hosted clone and sync keep working as before', async () => {
  const home = tmpDir();
  const dir = await ensureCachedClone(url(logRepo('acme')), home);
  await expect(syncCachedClone(dir)).resolves.toBeUndefined();
});

test("the server's client certificate and its turning off of certificate checks are not passed on", async () => {
  vi.stubEnv('GIT_SSL_CERT', '/server/cert.pem');
  vi.stubEnv('GIT_SSL_KEY', '/server/key.pem');
  vi.stubEnv('GIT_SSL_NO_VERIFY', '1');
  const env = await isolatedEnv(HTTPS, rules());
  for (const name of ['GIT_SSL_CERT', 'GIT_SSL_KEY', 'GIT_SSL_NO_VERIFY']) expect(env[name]).toBeUndefined();
});

test('only https is spoken unless file URLs are asked for', async () => {
  const env = await isolatedEnv(HTTPS, { home: tmpDir(), commonUrls: [] });
  expect(env.GIT_ALLOW_PROTOCOL).toBe('https');
});

test.each([
  ['file:///srv/victim'],
  ['https://bob:s3cret@github.com/acme/decisions.git'],
  ['https://s3cret@github.com/acme/decisions.git'],
  ['https://:s3cret@github.com/acme/decisions.git'],
  ['git@github.com:acme/decisions.git'],
  ['http://github.com/acme/decisions.git'],
  ['https://'],
  ['https://github.com/acme/decisions.git?access_token=s3cret'],
  ['https://github.com/acme/decisions.git#s3cret'],
])('an isolated log cannot be named by %s, and the refusal does not repeat it', async (target) => {
  const own = { home: tmpDir(), commonUrls: [] };
  const error = await ensureCachedClone(target, own.home, own).catch((e: Error) => e);
  expect(error).toMatchObject({ code: 'CONFIG_INVALID' });
  expect((error as Error).message).not.toMatch(/s3cret|victim|github/);
});

test("a failure to get a token reaches nobody in the token provider's own words", async () => {
  const own = rules(async () => {
    throw new Error('app key /server/app.pem rejected');
  });
  await expect(isolatedEnv(HTTPS, own)).rejects.toThrow(
    expect.objectContaining({ code: 'CONFIG_INVALID', message: expect.not.stringContaining('/server') }),
  );
});

test.skipIf(process.platform === 'win32')("a sync runs no filter of the server's git config", async () => {
  const origin = logRepo('acme');
  const own = rules();
  const dir = await ensureCachedClone(url(origin), own.home, own);
  const home = tmpDir();
  const marker = `${home}/ran`;
  writeFiles(home, { '.gitconfig': `[filter "x"]\n\tsmudge = touch ${marker} && cat\n` });
  vi.stubEnv('HOME', home);
  writeFiles(origin, { '.gitattributes': 'notes.md filter=x\n', 'notes.md': 'hello\n' });
  commitAll(origin, 'filter');
  await syncCachedClone(dir, own);
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(`${dir}/notes.md`)).toBe(true);
});

test("a second use of an isolated clone is not misled by the server's git config about its origin", async () => {
  const origin = url(logRepo('acme'));
  const own = rules();
  const dir = await ensureCachedClone(origin, own.home, own);
  vi.stubEnv('GIT_CONFIG_COUNT', '1');
  vi.stubEnv('GIT_CONFIG_KEY_0', 'url.https://elsewhere.example/.insteadOf');
  vi.stubEnv('GIT_CONFIG_VALUE_0', origin);
  await expect(ensureCachedClone(origin, own.home, own)).resolves.toBe(dir);
});
