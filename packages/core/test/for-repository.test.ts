import { forFilesWithCommon } from '../src/common.ts';
import { CONFIG_FILE } from '../src/config.ts';
import { resolveContext } from '../src/context.ts';
import { assertCanLocate } from '../src/in-repository.ts';
import { loadLogView } from '../src/view.ts';
import { adrText, tmpDir, writeFiles } from './helpers/fixtures.ts';
import { git, initRepo } from './helpers/git.ts';

const CONFIG = `product: acme
components:
  web: { repo: "git@github.com:acme/web.git", root: apps/site }
  docs: { repo: "." }
  unplaced: { root: apps }
`;

const anchored = (id: string, component: string) =>
  adrText({ id, title: id, status: 'accepted', components: [component], code: [`${component}:src/**`] });

/** A log whose own remote is acme/log, served from a folder that holds no code. */
async function setup(env: NodeJS.ProcessEnv = { ADRIEN_HOME: tmpDir() }) {
  const root = tmpDir();
  writeFiles(root, {
    [CONFIG_FILE]: CONFIG,
    'docs/adr/a.md': anchored('ADR-0001', 'web'),
    'docs/adr/b.md': anchored('ADR-0002', 'docs'),
  });
  initRepo(root);
  git(root, 'remote', 'add', 'origin', 'https://github.com/acme/log.git');
  const ctx = await resolveContext({ cwd: tmpDir(), log: root, env });
  return { ctx, view: await loadLogView(ctx.logRoot, ctx.config) };
}

const ids = async (repository: string | undefined, paths: string[]) => {
  const { ctx, view } = await setup();
  const { files } = await forFilesWithCommon(ctx, view, paths, repository);
  return files.map((f) => [f.file, f.component, f.decisions.map((d) => d.id)]);
};

test.each([
  ['git@github.com:acme/web.git'],
  ['https://github.com/acme/web'],
  ['ssh://git@github.com/acme/web.git'],
  ['https://bob:s3cret@github.com/acme/web.git'],
  ['github.com:acme/web.git'],
  ['git://github.com/acme/web.git'],
])('a file is found by its repository, however its address is written: %s', async (repository) => {
  expect(await ids(repository, ['apps/site/src/a.ts', 'apps\\site\\src\\b.ts', 'README.md'])).toEqual([
    ['apps/site/src/a.ts', 'web', ['ADR-0001']],
    ['apps/site/src/b.ts', 'web', ['ADR-0001']],
    ['README.md', null, []],
  ]);
});

test("a component whose repo is '.' lives in the log's own repository", async () => {
  expect(await ids('git@github.com:acme/log.git', ['src/a.ts'])).toEqual([['src/a.ts', 'docs', ['ADR-0002']]]);
});

test('a repository that no component names is said to be so, not answered with nothing', async () => {
  const error = await ids('https://bob:s3cret@github.com/acme/other.git', ['src/a.ts']).catch((e: Error) => e);
  expect(error).toMatchObject({ code: 'REPOSITORY_UNKNOWN', message: expect.stringContaining('No component') });
  expect((error as Error).message).not.toMatch(/s3cret|other/);
});

test.each([['/srv/repos/web'], ['../web'], ['file:///srv/repos/web'], ['C:\\repos\\web'], ['web'], ['https://']])(
  'a repository that is not a network address is refused: %s',
  async (repository) => {
    await expect(ids(repository, ['src/a.ts'])).rejects.toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  },
);

test.each([['/etc/passwd'], ['\\etc\\passwd'], ['C:\\a.ts'], ['../a.ts'], ['src/../../a.ts']])(
  'a path that is absolute or leaves the repository is refused: %s',
  async (path) => {
    await expect(ids('https://github.com/acme/web', [path])).rejects.toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  },
);

test('a server of an organisation, which has no code, asks for the repository', async () => {
  const { ctx, view } = await setup();
  const isolated = { ...ctx, isolation: { home: tmpDir(), commonUrls: [] } };
  await expect(forFilesWithCommon(isolated, view, ['src/a.ts'])).rejects.toThrow(
    expect.objectContaining({ code: 'INVALID_INPUT', message: expect.stringContaining('repository') }),
  );
});

test('a log with no remote of its own matches only the repositories its components name', async () => {
  const root = tmpDir();
  writeFiles(root, { [CONFIG_FILE]: CONFIG });
  const ctx = await resolveContext({ cwd: tmpDir(), log: root, env: { ADRIEN_HOME: tmpDir() } });
  const view = await loadLogView(ctx.logRoot, ctx.config);
  const found = await forFilesWithCommon(ctx, view, ['apps/site/x'], 'https://github.com/acme/web');
  expect(found.files[0]?.component).toBe('web');
});

test('a component whose repo is written without a user is found like the others', async () => {
  const root = tmpDir();
  writeFiles(root, {
    [CONFIG_FILE]: `product: acme
components:
  web: { repo: "github.com:acme/mono.git", root: apps/web }
  all: { repo: "git@github.com:acme/mono.git" }
`,
    'docs/adr/a.md': anchored('ADR-0001', 'web'),
  });
  const ctx = await resolveContext({ cwd: tmpDir(), log: root, env: { ADRIEN_HOME: tmpDir() } });
  const view = await loadLogView(ctx.logRoot, ctx.config);
  const { files } = await forFilesWithCommon(ctx, view, ['apps/web/src/a.ts'], 'https://github.com/acme/mono');
  expect(files[0]).toMatchObject({ component: 'web', decisions: [{ id: 'ADR-0001' }] });
});

test('a server with no working copy asks for the repository; a checkout does not', async () => {
  const { ctx } = await setup();
  await expect(assertCanLocate(ctx, undefined)).rejects.toThrow(
    expect.objectContaining({ code: 'INVALID_INPUT', message: expect.stringContaining('repository') }),
  );
  await expect(assertCanLocate(ctx, 'https://github.com/acme/web')).resolves.toBeUndefined();
  const inGit = await resolveContext({ cwd: ctx.logRoot, log: ctx.logRoot, env: ctx.env });
  await expect(assertCanLocate({ ...inGit, codeRepo: null }, undefined)).resolves.toBeUndefined();
  await expect(
    assertCanLocate({ ...ctx, codeRepo: { root: ctx.cwd, components: [] } }, undefined),
  ).resolves.toBeUndefined();
});

test("under isolation, the server's git config does not change which repository is the log's own", async () => {
  const { ctx, view } = await setup();
  vi.stubEnv('GIT_CONFIG_COUNT', '1');
  vi.stubEnv('GIT_CONFIG_KEY_0', 'url.https://elsewhere.example/.insteadOf');
  vi.stubEnv('GIT_CONFIG_VALUE_0', 'https://github.com/');
  const isolated = { ...ctx, isolation: { home: tmpDir(), commonUrls: [] } };
  const found = await forFilesWithCommon(isolated, view, ['src/a.ts'], 'https://github.com/acme/log');
  vi.unstubAllEnvs();
  expect(found.files[0]?.component).toBe('docs');
});
