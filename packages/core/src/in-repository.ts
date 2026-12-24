import { posix, resolve, win32 } from 'node:path';
import type { Context } from './context.ts';
import { AdrienError } from './errors.ts';
import { gitToplevel, remoteUrl } from './git.ts';
import { toPosix } from './log.ts';
import { normalizeRepoUrl } from './repo-url.ts';

/** An address another machine can have: `https`, `http` or `ssh`, or `user@host:path`. Never a path or `file:`. */
const NETWORK = /^((https?|ssh):\/\/[^/]|[\w.-]+@[\w.-]+:)/i;

/** A folder that stands for the caller's repository: paths are only compared with it, never read. */
const CALLER = resolve('/adrien-caller-repository');

const invalid = (message: string) => new AdrienError('INVALID_INPUT', message);

/** The identity of a remote address, or null when it is not one. */
function identityOf(url: string): string | null {
  const trimmed = url.trim();
  if (!NETWORK.test(trimmed) || (trimmed.includes('://') && !URL.canParse(trimmed))) return null;
  return normalizeRepoUrl(trimmed);
}

function assertInRepository(path: string): void {
  const posixPath = toPosix(path);
  const out = posix.normalize(posixPath).split('/')[0] === '..';
  if (out || posix.isAbsolute(posixPath) || win32.isAbsolute(path)) {
    throw invalid('Give each file as a path relative to the root of its repository.');
  }
}

/**
 * `ctx` as seen from a code repository the server does not have (ADR-0043): its components are those whose `repo` is
 * `repository`, or `.` when it is the log's own. Neither the address nor its credentials are ever repeated.
 */
export async function contextInRepository(ctx: Context, repository: string, paths: string[]): Promise<Context> {
  const identity = identityOf(repository);
  if (identity === null) {
    throw invalid('`repository` is the address of a git remote: an https or ssh URL, never a local path.');
  }
  for (const path of paths) assertInRepository(path);
  const top = await gitToplevel(ctx.logRoot);
  const origin = top ? await remoteUrl(top) : null;
  const own = origin === null ? null : identityOf(origin);
  const components = Object.entries(ctx.config.components)
    .filter(([, def]) => (def.repo === '.' ? own : identityOf(def.repo ?? '')) === identity)
    .map(([id]) => id);
  if (!components.length) {
    throw new AdrienError(
      'REPOSITORY_UNKNOWN',
      'No component of this log names this repository, so its decisions cannot be found: that does not mean none applies. Set `repo` of a component in adrien.config.yaml.',
    );
  }
  return { ...ctx, cwd: CALLER, codeRepo: { root: CALLER, components } };
}
