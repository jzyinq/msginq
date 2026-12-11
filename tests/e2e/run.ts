import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';
import { createSignalServer } from '../../apps/signal/src/index';
import { createCloudflareTurnIssuer } from '../../apps/signal/src/turn';
import { freePort, startCoturn } from '../../scripts/coturn.mjs';

const turnMode = process.env.MSGINQ_E2E_TURN;
if (turnMode !== undefined && turnMode !== 'cloudflare' && turnMode !== 'cloudflare-tls') {
  throw new Error('Invalid MSGINQ_E2E_TURN mode');
}
const hosted = turnMode !== undefined;
const tlsOnly = turnMode === 'cloudflare-tls';
const childEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key !== 'TURN_KEY_ID' && key !== 'TURN_KEY_API_TOKEN'),
) as NodeJS.ProcessEnv;

const name = `msginq-e2e-${randomBytes(8).toString('hex')}`;
const secret = randomBytes(32).toString('hex');
let signal: ReturnType<typeof createSignalServer> | undefined;
let web: Awaited<ReturnType<typeof preview>> | undefined;
let containerCreated = false;
let exitCode = 1;
let child: ReturnType<typeof spawn> | undefined;
let outputDir: string | undefined;
let interrupted = false;
const interrupt = () => {
  interrupted = true;
  child?.kill('SIGTERM');
};
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
try {
  const build = spawnSync('npm', ['run', 'build', '--workspace', '@msginq/web'], { stdio: 'inherit', env: childEnv });
  if (build.status !== 0) throw new Error('Web build failed');
  const signalPort = await freePort('127.0.0.1');
  const webPort = await freePort('127.0.0.1');
  if (hosted) {
    const keyId = process.env.TURN_KEY_ID;
    const keySecret = process.env.TURN_KEY_API_TOKEN;
    if (!keyId || !keySecret) throw new Error('Hosted TURN credentials are not configured');
    const issue = createCloudflareTurnIssuer({ keyId, keySecret });
    signal = createSignalServer({ origin: `http://127.0.0.1:${webPort}`, turnIssuer: async () => {
      const servers = await issue();
      if (!tlsOnly) return servers;
      return servers.map((server) => ({
        ...server,
        urls: (Array.isArray(server.urls) ? server.urls : [server.urls])
          .filter((url): url is string => typeof url === 'string' && url === 'turns:turn.cloudflare.com:443?transport=tcp'),
      }));
    } });
  } else {
    const turnPort = await freePort('127.0.0.1');
    const started = startCoturn({
      name, label: `msginq.e2e=${name}`, listeningIp: '127.0.0.1', port: turnPort, secret,
      realm: 'msginq-e2e.invalid', log: false,
    });
    if (!started) throw new Error('Could not start local coturn container');
    containerCreated = true;
    signal = createSignalServer({ origin: `http://127.0.0.1:${webPort}`, turn: {
      urls: `turn:127.0.0.1:${turnPort}?transport=udp`, sharedSecret: secret,
    } });
  }
  await signal.listen(signalPort, '127.0.0.1');
  web = await preview({
    root: 'apps/web', configFile: false,
    preview: { host: '127.0.0.1', port: webPort, strictPort: true,
      proxy: { '/signal': { target: `ws://127.0.0.1:${signalPort}`, ws: true },
        '^/i(?:/|$)': { target: `http://127.0.0.1:${signalPort}` } } },
  });
  if (interrupted) throw new Error('Fixture interrupted');
  outputDir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'msginq-e2e-'));
  child = spawn('npx', ['playwright', 'test', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: {
      ...childEnv,
      E2E_BASE_URL: `http://127.0.0.1:${webPort}`,
      E2E_OUTPUT_DIR: outputDir,
      ...(tlsOnly ? { E2E_EXPECT_RELAY_PROTOCOL: 'tls' } : {}),
    },
  });
  exitCode = await new Promise<number>((resolve) => {
    child!.once('error', () => resolve(1));
    child!.once('exit', (code) => resolve(code ?? 1));
  });
} catch {
  console.error('E2E fixture setup failed');
} finally {
  try {
    if (web) await new Promise<void>((resolve) => web!.httpServer.close(() => resolve()));
    if (signal) await signal.close();
  } finally {
    if (containerCreated) spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', env: childEnv });
    if (outputDir) await rm(outputDir, { recursive: true, force: true });
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
process.exitCode = exitCode;
