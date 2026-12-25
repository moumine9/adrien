import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/index.js', import.meta.url));

// Runs the bundle in a Node that says it is `version`.
function runAs(version: string) {
  const versions = `{ value: { ...process.versions, node: ${JSON.stringify(version)} } }`;
  const preload = `data:text/javascript,${encodeURIComponent(`Object.defineProperty(process, 'versions', ${versions});`)}`;
  return spawnSync(process.execPath, ['--import', preload, dist, '--version'], { encoding: 'utf8' });
}

// `pretest` builds the bundle; a bare `vitest run` without a build skips this file instead of failing on it.
describe.runIf(existsSync(dist))('the Node version', () => {
  test.each(['22.24.0', '25.9.0'])('Node %s is refused with what to do, and nothing on stdout', (version) => {
    const run = runAs(version);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toBe(
      `adrien: Node 26 or later is required, and this is Node ${version}. Update Node, then try again.\n`,
    );
  });

  test.each(['26.0.0', '100.1.0'])('Node %s is accepted', (version) => {
    const run = runAs(version);
    expect(run.stderr).toBe('');
    expect(run.stdout).toMatch(/^\d+\.\d+\.\d+/);
    expect(run.status).toBe(0);
  });
});
