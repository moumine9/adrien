#!/usr/bin/env node
import { createRequire } from 'node:module';

// Only this file loads on a Node that is too old, so it imports nothing else before the check: the rest of Adrien may
// use syntax or modules that Node does not have.
const { engines } = createRequire(import.meta.url)('../package.json') as { engines: { node: string } };
const required = Number.parseInt(engines.node.replace('>=', ''), 10);
const current = process.versions.node;

if (Number.parseInt(current, 10) < required) {
  process.stderr.write(
    `adrien: Node ${required} or later is required, and this is Node ${current}. Update Node, then try again.\n`,
  );
  process.exitCode = 1;
} else {
  await import('./main.ts');
}
