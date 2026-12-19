// Claude Code runs this when it is about to finish (see ../settings.json). It
// runs CI's format and lint checks on files that differ from origin/master, and
// hands any problems back to Claude once. If some remain after that, it lets
// Claude finish and tells the user, so it can never loop.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const project = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/** The project folder, plus any other worktree this session has mentioned. */
function folders() {
  const transcript =
    input.transcript_path && existsSync(input.transcript_path) ? readFileSync(input.transcript_path, 'utf8') : '';
  const worktrees = git(project, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
  const root = git(project, 'rev-parse', '--show-toplevel').trim();
  return worktrees.filter((path) => existsSync(path) && (path === root || transcript.includes(path)));
}

/** Source files that are new or changed since origin/master, committed or not. */
function changedFiles(folder) {
  let base = 'HEAD';
  try {
    base = git(folder, 'merge-base', 'HEAD', 'origin/master').trim();
  } catch {
    // Without origin/master, only uncommitted changes are checked.
  }
  const changed = git(folder, 'diff', '--name-only', '--diff-filter=d', '-z', base);
  const untracked = git(folder, 'ls-files', '--others', '--exclude-standard', '-z');
  return [...new Set((changed + untracked).split('\0'))].filter((file) => /\.(ts|mts|js|mjs|svelte|css)$/.test(file));
}

const problems = [];
const broken = [];

function check(folder, name, script, args) {
  const path = join(folder, 'node_modules', script);
  if (!existsSync(path)) {
    broken.push(`${name} is not installed in ${folder}; run npm install there.`);
    return;
  }
  const result = spawnSync(process.execPath, [path, ...args], { cwd: folder, encoding: 'utf8' });
  const output = `${result.stdout}${result.stderr}`.trim();
  // Both tools exit with 1 for problems in the code, and 2 if they could not run.
  if (result.status === 1) problems.push(`${name} in ${folder}:\n${output}`);
  else if (result.status !== 0) broken.push(`${name} could not run in ${folder}:\n${output}`);
}

for (const folder of folders()) {
  const files = changedFiles(folder);
  if (files.length === 0) continue;
  check(folder, 'Prettier', 'prettier/bin/prettier.cjs', ['--check', '--', ...files]);
  const linted = files.filter((file) => !file.endsWith('.css'));
  if (linted.length > 0) check(folder, 'ESLint', 'eslint/bin/eslint.js', ['--no-warn-ignored', '--', ...linted]);
}

// Claude reads this, so keep a long report from filling its context.
const shorten = (text) => (text.length > 8000 ? `${text.slice(0, 8000)}\n… (shortened)` : text);

if (problems.length > 0 && !input.stop_hook_active) {
  const reason = [
    'The format and lint checks that CI runs found problems in changed files.',
    'Fix the ones in files you changed. For formatting, run `npx prettier --write <files>` in the folder named below',
    'instead of editing by hand. Fix lint errors in the code, and do not switch rules off to silence them.',
    'Other sessions may share this repository. Leave files you did not change alone and tell the user about them.',
    '',
    ...problems,
  ].join('\n');
  console.log(JSON.stringify({ decision: 'block', reason: shorten(reason) }));
} else if (problems.length + broken.length > 0) {
  console.log(
    JSON.stringify({ systemMessage: shorten(['Format and lint check:', ...problems, ...broken].join('\n')) }),
  );
}
