import type { Isolation } from '@adrien/core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerTools } from './tools.ts';

export interface ServerOptions {
  cwd: string;
  log?: string;
  env?: NodeJS.ProcessEnv;
  today?: () => string;
  version?: string;
  /** Serves one organisation of a hosted server (ADR-0040): its log stays inside its home, and is only read (ADR-0043). */
  isolation?: Isolation;
  /** Told of every unexpected error; an organisation is only answered that there was one. */
  onInternalError?: (error: Error) => void;
}

// The same guidance `adrien init --agents` writes into AGENTS.md, for agents that only see the MCP server.
const READING =
  'Before changing code, call the `adr_for_files` tool with the files you will touch, and follow the `review_rule` of every binding ADR, in the code you write or change (do not rewrite other code only to make it comply). If your change contradicts an accepted ADR, stop and tell the user instead of working around it.';
const INSTRUCTIONS = `${READING} Record a new durable decision with \`adr_propose\`. To change an existing ADR, read it with \`adr_get\` and pass its \`revision\` to \`adr_propose_change\` as \`base_revision\`: if the ADR changed since you read it the call fails with ADR_CONFLICT, so read it again and redo your change. Never set an ADR's status to \`accepted\` yourself.`;

export function createAdrienServer(opts: ServerOptions): McpServer {
  const server = new McpServer(
    { name: 'adrien', version: opts.version ?? '0.0.0' },
    { instructions: opts.isolation ? READING : INSTRUCTIONS },
  );
  registerTools(server, opts);
  return server;
}

export async function startStdio(opts: ServerOptions): Promise<void> {
  await createAdrienServer(opts).connect(new StdioServerTransport());
}
