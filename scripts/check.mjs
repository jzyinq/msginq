#!/usr/bin/env node
// Runs every type-check pass in the repo and stops at the first failure.
// Each project type-checks what the others cannot see:
//   tsconfig.json              - packages/protocol sources and tests
//   tsconfig.tools.json        - root and web config files (vite, playwright)
//   apps/signal/tsconfig.json  - the signaling server and its tests
//   apps/web/tsconfig.test.json - the web unit tests, which run under Node
//   tests/tsconfig.json        - the e2e suite
// plus svelte-check for the web app sources, which plain tsc cannot do.

import { execFileSync } from 'node:child_process';

const projects = [
  'tsconfig.json',
  'tsconfig.tools.json',
  'apps/signal/tsconfig.json',
  'apps/web/tsconfig.test.json',
  'tests/tsconfig.json',
];

const passes = [
  ...projects.map((project) => ['tsc', '--noEmit', '--project', project]),
  ['npm', 'run', 'check', '--workspace', '@msginq/web'],
];

for (const args of passes) {
  const label = args[0] === 'tsc' ? args[3] : `${args[1]} ${args[2]}`;
  console.log(`checking ${label}`);
  try {
    execFileSync(args[0], args.slice(1), { stdio: 'inherit' });
  } catch {
    console.error(`type check failed: ${label}`);
    process.exit(1);
  }
}
