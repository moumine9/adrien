import type {
  AdrResponse,
  AdrsResponse,
  ApiError,
  CheckResponse,
  ForResponse,
  GraphResponse,
  MetaResponse,
  WorkspacesResponse,
} from '@adrien/api/contract';
import { type DecisionFilters, toApiQuery } from './filters.ts';

/** A failed API call, carrying the server's own `error.message` when it sent one. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

/** 4xx: asking again will not help, so queries do not retry these. */
export function isClientError(err: unknown): boolean {
  return err instanceof ApiRequestError && err.status >= 400 && err.status < 500;
}

const isApiError = (body: unknown): body is ApiError =>
  typeof body === 'object' &&
  body !== null &&
  typeof (body as ApiError).error === 'object' &&
  typeof (body as ApiError).error?.message === 'string';

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

/**
 * The folder this page is served from, without its last slash: empty at the root, `/tools/adrien` behind a proxy that
 * serves it there. The routes live in the hash, so they are never part of it.
 * Leading slashes are made one: `//host/` would name another server.
 */
const pageFolder = (): string => window.location.pathname.replace(/^\/+/, '/').replace(/\/[^/]*$/, '');

/** GET a path under `/api`, next to this page. */
export async function apiGet<T>(path: string, params?: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const query = params?.toString();
  const url = query ? `${path}?${query}` : path;
  let res: Response;
  try {
    // The time is for the log of whoever serves this page.
    const headers = { accept: 'application/json', 'x-datetime': new Date().toISOString() };
    res = await fetch(`${pageFolder()}${url}`, { headers, signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiRequestError(
      'Could not reach the Adrien server. Check that `adrien serve` is still running, then reload.',
      0,
      'NETWORK',
    );
  }

  const isJson = (res.headers.get('content-type') ?? '').includes('json');
  if (!res.ok) {
    const body = isJson ? await readJson(res) : undefined;
    if (isApiError(body)) throw new ApiRequestError(body.error.message, res.status, body.error.code);
    throw new ApiRequestError(
      `The server answered ${res.status}${res.statusText ? ` ${res.statusText}` : ''} for ${path}.`,
      res.status,
      'HTTP_ERROR',
    );
  }
  if (!isJson) {
    throw new ApiRequestError(
      `Expected JSON from ${path} but got ${res.headers.get('content-type') || 'no content type'}. Is this page served by \`adrien serve\`?`,
      res.status,
      'BAD_RESPONSE',
    );
  }
  return (await res.json()) as T;
}

/** The API root for a workspace: `/api` with no workspace, `/api/w/<name>` for a named one. */
export function apiBase(workspace: string | undefined): string {
  return workspace === undefined ? '/api' : `/api/w/${encodeURIComponent(workspace)}`;
}

/** Every call takes the workspace first (undefined on the flat routes). */
export const api = {
  workspaces: (signal?: AbortSignal) => apiGet<WorkspacesResponse>('/api/workspaces', undefined, signal),
  meta: (workspace: string | undefined, signal?: AbortSignal) =>
    apiGet<MetaResponse>(`${apiBase(workspace)}/meta`, undefined, signal),
  adrs: (workspace: string | undefined, filters: DecisionFilters, signal?: AbortSignal) =>
    apiGet<AdrsResponse>(`${apiBase(workspace)}/adrs`, toApiQuery(filters), signal),
  adr: (workspace: string | undefined, id: string, signal?: AbortSignal) =>
    apiGet<AdrResponse>(`${apiBase(workspace)}/adrs/${encodeURIComponent(id)}`, undefined, signal),
  graph: (workspace: string | undefined, signal?: AbortSignal) =>
    apiGet<GraphResponse>(`${apiBase(workspace)}/graph`, undefined, signal),
  forFiles: (workspace: string | undefined, paths: string[], signal?: AbortSignal) =>
    apiGet<ForResponse>(`${apiBase(workspace)}/for`, new URLSearchParams(paths.map((p) => ['path', p])), signal),
  check: (workspace: string | undefined, lint: boolean, signal?: AbortSignal) =>
    apiGet<CheckResponse>(`${apiBase(workspace)}/check`, lint ? new URLSearchParams({ lint: '1' }) : undefined, signal),
};
