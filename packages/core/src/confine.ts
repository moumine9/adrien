import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { CONFIG_FILE, type LogConfig } from './config.ts';
import { AdrienError } from './errors.ts';
import { git } from './git.ts';
import { HOSTED_LIMITS } from './limits.ts';
import { toPosix } from './log.ts';
import { isInside } from './paths.ts';

const refuse = (what: string) =>
  new AdrienError('CONFIG_INVALID', `This log cannot be served: ${what} leads outside its repository.`);

/** Whether `path` is a place a log may use: in the clone, and not in git's own folder, whose config can hold secrets. */
const allowed = (path: string, clone: string) => isInside(path, clone) && !isInside(path, join(clone, '.git'));

/** The real target of a link, or null when it has none. */
function target(link: string): string | null {
  try {
    return realpathSync.native(link);
  } catch {
    return null;
  }
}

/**
 * Refuses a clone that holds a symbolic link leading out of it (ADR-0040): every later read or write of the log follows
 * links, so they are judged once, before the first file is opened. A link that leads nowhere cannot be judged.
 */
export function assertLinksConfined(clone: string, dir = clone): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (dir === clone && entry.name === '.git') continue;
    if (entry.isSymbolicLink()) {
      const real = target(path);
      if (real === null || !allowed(real, clone)) throw refuse(`the link ${relative(clone, path)}`);
    } else if (entry.isDirectory()) assertLinksConfined(clone, path);
  }
}

/** Refuses a config whose `adr_dir` or component `root` names a place outside the clone. */
export function assertConfigConfined(clone: string, logRoot: string, config: LogConfig): void {
  // An absolute path is joined to the root by some readers and resolved by others: neither may lead out.
  // The file system reads a `\` in a name as it is, other readers as `/`: both readings must stay inside.
  const forms = [config.adr_dir, toPosix(config.adr_dir)].map((dir) => resolve(logRoot, dir));
  if (!forms.every((path) => allowed(path, clone))) throw refuse(`adr_dir in ${CONFIG_FILE}`);
  if (forms.some((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === false)) {
    throw new AdrienError('CONFIG_INVALID', `adr_dir in ${CONFIG_FILE} is not a folder.`);
  }
  for (const [id, component] of Object.entries(config.components)) {
    if (!allowed(resolve(clone, toPosix(component.root ?? '.')), clone)) throw refuse(`the root of component ${id}`);
  }
}

/**
 * Refuses a repository that commits an `.adrien` folder: it is where Adrien opens its index database and its locks, so
 * what is there must be Adrien's own, never a customer's.
 */
export async function assertNoCommittedState(clone: string): Promise<void> {
  const tracked = await git(
    clone,
    ['ls-files', '--', ':(glob)**/.adrien/**', ':(glob)**/.adrien'],
    undefined,
    HOSTED_LIMITS.file,
  );
  // In a repository, no answer is one that was too long to read.
  if (tracked || (tracked === null && existsSync(join(clone, '.git'))))
    throw new AdrienError('CONFIG_INVALID', 'This log cannot be served: it commits an .adrien folder.');
}
