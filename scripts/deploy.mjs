// Builds the app and uploads it to the server. Settings come from .env.deploy:
//   DEPLOY_HOST=user@host  DEPLOY_PORT=22  APP_DOMAIN=chat.example.com
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
if (existsSync('.env.deploy')) process.loadEnvFile('.env.deploy');
const { DEPLOY_HOST: host, DEPLOY_PORT: port = '22', APP_DOMAIN: domain } = process.env;
if (!host || !domain || !/^[a-z0-9.-]+$/.test(domain)) {
  console.error('Set DEPLOY_HOST and APP_DOMAIN in .env.deploy.');
  process.exit(1);
}

const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' });
const remote = (script) =>
  execFileSync('ssh', ['-p', port, host, script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const out = 'dist/deploy';

// The build strips types and runs nothing; verify the working copy first, so
// a broken change never reaches the server. Lint stays out of this gate: it
// reports style, not breakage, and CI covers it.
run('npm', ['run', 'typecheck']);
run('npm', ['test']);

rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/caddy`, { recursive: true });
run('npm', ['run', 'build', '--workspace', '@msginq/web']);
await build({
  entryPoints: ['apps/signal/src/main.ts'],
  outfile: `${out}/signal/signal.mjs`,
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'esm',
  // ws is CommonJS and loads Node's own modules with require.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  external: ['bufferutil', 'utf-8-validate'],
});
cpSync('apps/web/dist', `${out}/web`, { recursive: true });
cpSync('deploy/Caddyfile', `${out}/caddy/Caddyfile`);
cpSync('deploy/compose.yml', `${out}/compose.yml`);
cpSync('deploy/configure.sh', `${out}/configure.sh`);
writeFileSync(`${out}/.env`, `APP_DOMAIN=${domain}\n`);

const checksums = () =>
  remote('mkdir -p msginq && cd msginq && sha256sum signal/signal.mjs caddy/Caddyfile 2>/dev/null || true').split('\n');
const before = checksums();
// The page goes last, so that it never points to files that are not there yet.
const upload = ['-rlpc', '--chmod=D755,F644', '-e', `ssh -p ${port}`];
run('rsync', [...upload, '--exclude=/web/index.html', `${out}/`, `${host}:msginq/`]);
run('rsync', [...upload, '--delete', `${out}/web/`, `${host}:msginq/web/`]);

if (remote('cd msginq && test -s secrets/turn.env && echo yes || true').trim() !== 'yes') {
  console.log(
    `\nUploaded. Now enter the secrets, then deploy again:\n  ssh -t -p ${port} ${host} sh msginq/configure.sh`,
  );
  process.exit(0);
}
// Restarting signaling ends every open room, so do it only for new code.
const after = checksums();
const changed = ['signal', 'caddy'].filter(
  (name) => after.find((line) => line.includes(` ${name}/`)) !== before.find((line) => line.includes(` ${name}/`)),
);
console.log(
  remote(
    `cd msginq && docker compose up -d --remove-orphans 2>&1${
      changed.length ? ` && docker compose up -d --no-deps --force-recreate ${changed.join(' ')} 2>&1` : ''
    }`,
  ),
);
console.log(
  changed.includes('signal')
    ? 'Signaling restarted; open rooms have ended.'
    : 'Signaling code is unchanged, so open rooms were kept.',
);

for (let attempt = 1; ; attempt += 1) {
  const response = await fetch(`https://${domain}/healthz`).catch(() => undefined);
  if (response?.ok) break;
  if (attempt === 20) {
    console.error(`https://${domain}/healthz is not responding.`);
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 2_000));
}
console.log(`https://${domain} is up.`);
