import { isWorkspaceName, workspaceNameOf } from './config.ts';
import { type Context, type Isolation, resolveContext, splitEntries } from './context.ts';
import { AdrienError } from './errors.ts';

/** The name of the only workspace of an instance whose log has no usable name of its own. */
export const DEFAULT_WORKSPACE = 'default';

/** One log to serve: `name` overrides the log's own workspace name; no `log` means discover it from cwd. */
export interface WorkspaceSpec {
  name?: string;
  log?: string;
}

export interface Workspace {
  name: string;
  ctx: Context;
}

/** A log of an organisation that could not be served, and why. */
export interface RefusedWorkspace extends WorkspaceSpec {
  message: string;
}

export interface Workspaces {
  readonly all: readonly Workspace[];
  /** Only under isolation: self-hosted, a log that cannot be served stops the whole instance. */
  readonly refused: readonly RefusedWorkspace[];
  names(): string[];
  get(name: string): Workspace;
  only(): Workspace;
}

/**
 * Parses `name=log` or `log` entries. An entry is named only when the text before its first `=` is a valid workspace
 * name (a name with nothing after it is an error); otherwise the whole entry is a log (so a URL's `?ref=` or a path with `=` survives).
 */
export function parseWorkspaceSpecs(entries: readonly string[]): WorkspaceSpec[] {
  const specs: WorkspaceSpec[] = [];
  for (const raw of entries) {
    const entry = raw.trim();
    if (entry === '') continue;
    const eq = entry.indexOf('=');
    const name = eq > 0 ? entry.slice(0, eq).trim() : '';
    const log = eq > 0 ? entry.slice(eq + 1).trim() : '';
    if (name !== '' && isWorkspaceName(name)) {
      if (log === '') throw new AdrienError('INVALID_INPUT', `Workspace "${name}" has no log after "=".`);
      specs.push({ name, log });
    } else specs.push({ log: entry });
  }
  return specs;
}

export function workspaceSpecsFromEnv(text: string | undefined): WorkspaceSpec[] {
  return parseWorkspaceSpecs(splitEntries(text));
}

/** Resolves every spec to a workspace. Names must be unique and each log may appear once. */
export async function resolveWorkspaces(opts: {
  cwd: string;
  specs: readonly WorkspaceSpec[];
  env?: NodeJS.ProcessEnv;
  isolation?: Isolation;
}): Promise<Workspaces> {
  // With no log given, self-hosted discovers one from the working directory; an organisation just has none.
  const specs = opts.specs.length || opts.isolation ? opts.specs : [{}];
  const all: Workspace[] = [];
  const byName = new Map<string, Workspace>();
  const logRoots = new Set<string>();
  const refused: RefusedWorkspace[] = [];
  // Where a log sits on the server, and which other workspaces exist, are not for an organisation's members (ADR-0040).
  const at = (ctx: Context) => (opts.isolation ? 'This log' : `The log at ${ctx.logSource}`);
  const add = async (spec: WorkspaceSpec) => {
    if (spec.name !== undefined && !isWorkspaceName(spec.name)) {
      throw new AdrienError('INVALID_INPUT', `"${spec.name}" is not a valid workspace name.`);
    }
    const ctx = await resolveContext({ cwd: opts.cwd, log: spec.log, env: opts.env, isolation: opts.isolation });
    // A single log that cannot name itself (a product with no ASCII letters) is still served, as "default".
    const name = spec.name ?? workspaceNameOf(ctx.config) ?? (specs.length === 1 ? DEFAULT_WORKSPACE : null);
    if (name === null) {
      throw new AdrienError(
        'INVALID_INPUT',
        `${at(ctx)} has no usable workspace name: set \`workspace\` in its adrien.config.yaml${opts.isolation ? '' : ' or pass name=<path>'}.`,
      );
    }
    if (byName.has(name)) throw new AdrienError('CONFIG_INVALID', `Two workspaces are named "${name}".`);
    if (logRoots.has(ctx.logRoot)) throw new AdrienError('CONFIG_INVALID', `${at(ctx)} is listed twice.`);
    const workspace = { name, ctx };
    all.push(workspace);
    byName.set(name, workspace);
    logRoots.add(ctx.logRoot);
  };
  for (const spec of specs) {
    try {
      await add(spec);
    } catch (e) {
      // One customer's broken log must not take the organisation's other workspaces down with it.
      if (!opts.isolation) throw e;
      // Another error's words can name the server's paths.
      refused.push({ ...spec, message: e instanceof AdrienError ? e.message : 'This log cannot be served.' });
    }
  }
  const names = () => all.map((w) => w.name);
  return {
    all,
    refused,
    names,
    get(name: string): Workspace {
      const workspace = byName.get(name);
      const why = workspace ? undefined : refused.find((r) => r.name === name);
      if (why) throw new AdrienError('CONFIG_INVALID', why.message);
      if (!workspace) {
        const known = opts.isolation ? '' : ` Known: ${names().join(', ')}.`;
        throw new AdrienError('CONFIG_NOT_FOUND', `No workspace "${name}".${known}`);
      }
      return workspace;
    },
    only(): Workspace {
      const only = all.length === 1 ? all[0] : undefined;
      if (only) return only;
      const several = opts.isolation ? 'name one' : `name one of ${names().join(', ')}`;
      throw new AdrienError(
        'CONFIG_NOT_FOUND',
        opts.isolation && !all.length ? 'There is no workspace.' : `This instance has several workspaces: ${several}.`,
      );
    },
  };
}
