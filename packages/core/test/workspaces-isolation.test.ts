import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFIG_FILE } from '../src/config.ts';
import type { Isolation } from '../src/context.ts';
import { resolveWorkspaces } from '../src/workspaces.ts';
import { tmpDir, writeFiles } from './helpers/fixtures.ts';
import { initRepo } from './helpers/git.ts';

const isolation = (): Isolation => ({ home: tmpDir(), commonUrls: [], allowLocalLogs: true });

function logUrl(config: string): string {
  const root = tmpDir();
  writeFiles(root, { [CONFIG_FILE]: config });
  initRepo(root);
  return pathToFileURL(root).href;
}

test('one refused log leaves the other workspaces of an organisation served', async () => {
  const good = logUrl('product: acme\n');
  const bad = logUrl('product: broken\nadr_dir: ../..\n');
  const all = await resolveWorkspaces({
    cwd: tmpDir(),
    specs: [{ name: 'broken', log: bad }, { log: good }],
    isolation: isolation(),
  });
  expect(all.names()).toEqual(['acme']);
  expect(all.refused).toEqual([{ name: 'broken', log: bad, message: expect.stringContaining('adr_dir') }]);
  expect(() => all.get('broken')).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  expect(() => all.get('nothing')).toThrow(expect.objectContaining({ code: 'CONFIG_NOT_FOUND' }));
});

test('a name or a log given twice refuses the second only', async () => {
  const one = logUrl('product: acme\n');
  const other = logUrl('product: acme\n');
  const all = await resolveWorkspaces({
    cwd: tmpDir(),
    specs: [{ log: one }, { log: other }, { name: 'again', log: one }, { name: 'not a name!', log: other }],
    isolation: isolation(),
  });
  expect(all.names()).toEqual(['acme']);
  expect(all.refused.map((r) => r.log)).toEqual([other, one, other]);
});

test('a failure that is not one of Adrien’s own reaches nobody in its own words', async () => {
  // A home that is a file: nothing can be made under it, on any system.
  const file = tmpDir();
  writeFiles(file, { taken: '' });
  const rules: Isolation = { home: join(file, 'taken'), commonUrls: [], allowLocalLogs: true };
  const all = await resolveWorkspaces({ cwd: tmpDir(), specs: [{ log: logUrl('product: a\n') }], isolation: rules });
  expect(all.refused[0]?.message).toBe('This log cannot be served.');
});

test('self-hosted still fails as a whole, and refuses nothing', async () => {
  const good = logUrl('product: acme\n');
  const env = { ADRIEN_HOME: tmpDir() };
  await expect(
    resolveWorkspaces({ cwd: tmpDir(), env, specs: [{ log: good }, { name: 'gone', log: '/nowhere' }] }),
  ).rejects.toThrow(expect.objectContaining({ code: 'CONFIG_NOT_FOUND' }));
  expect((await resolveWorkspaces({ cwd: tmpDir(), env, specs: [{ log: good }] })).refused).toEqual([]);
});

/** A folder log named by its path, as a sub-folder log is. */
function logDir(config: string): string {
  const root = tmpDir();
  writeFiles(root, { [CONFIG_FILE]: config });
  initRepo(root);
  return root;
}

test('a refusal of a log given by path says nothing of where it is', async () => {
  const one = logDir('product: acme\n');
  const nameless = logDir('product: "---"\n');
  const all = await resolveWorkspaces({
    cwd: tmpDir(),
    specs: [{ log: one }, { name: 'again', log: one }, { log: nameless }],
    isolation: isolation(),
  });
  expect(all.refused.map((r) => r.message)).toEqual([
    'This log is listed twice.',
    'This log has no usable workspace name: set `workspace` in its adrien.config.yaml.',
  ]);
});

test('an unknown or unnamed workspace does not list the other ones', async () => {
  const specs = [{ log: logUrl('product: acme\n') }, { log: logUrl('product: beta\n') }];
  const all = await resolveWorkspaces({ cwd: tmpDir(), specs, isolation: isolation() });
  expect(() => all.get('zzz')).toThrow(expect.objectContaining({ message: 'No workspace "zzz".' }));
  expect(() => all.only()).toThrow(
    expect.objectContaining({ message: 'This instance has several workspaces: name one.' }),
  );
  const none = await resolveWorkspaces({ cwd: tmpDir(), specs: [], isolation: isolation() });
  expect(() => none.only()).toThrow(expect.objectContaining({ message: 'There is no workspace.' }));
});
