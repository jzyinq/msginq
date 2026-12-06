import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';
import { createSignalServer } from '../../apps/signal/src/index';

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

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
  const build = spawnSync('npm', ['run', 'build', '--workspace', '@msginq/web'], { stdio: 'inherit' });
  if (build.status !== 0) throw new Error('Web build failed');
  const turnPort = await freePort();
  const signalPort = await freePort();
  const webPort = await freePort();
  // Host networking is needed so relay addresses are loopback addresses, not
  // unreachable Docker bridge addresses. Bind both listener and relay to loopback.
  const run = spawnSync('docker', [
    'run', '-d', '--rm', '--name', name, '--label', `msginq.e2e=${name}`,
    '--label', `com.docker.compose.project=${name}`,
    '--network', 'host', 'coturn/coturn:4.6.3',
    '-n', '--listening-ip=127.0.0.1', '--relay-ip=127.0.0.1',
    `--listening-port=${turnPort}`, '--min-port=49152', '--max-port=65535',
    '--realm=msginq-e2e.invalid', '--use-auth-secret', `--static-auth-secret=${secret}`,
    '--allow-loopback-peers', '--no-cli', '--no-tls', '--no-dtls',
    '--no-multicast-peers', '--no-stdout-log',
  ], { stdio: 'ignore' });
  if (run.status !== 0) throw new Error('Could not start local coturn container');
  containerCreated = true;
  signal = createSignalServer({ origin: `http://127.0.0.1:${webPort}`, turn: {
    urls: `turn:127.0.0.1:${turnPort}?transport=udp`, sharedSecret: secret,
  } });
  await signal.listen(signalPort, '127.0.0.1');
  web = await preview({
    root: 'apps/web', configFile: false,
    preview: { host: '127.0.0.1', port: webPort, strictPort: true,
      proxy: { '/signal': { target: `ws://127.0.0.1:${signalPort}`, ws: true } } },
  });
  if (interrupted) throw new Error('Fixture interrupted');
  outputDir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'msginq-e2e-'));
  child = spawn('npx', ['playwright', 'test', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, E2E_BASE_URL: `http://127.0.0.1:${webPort}`, E2E_OUTPUT_DIR: outputDir },
  });
  exitCode = await new Promise<number>((resolve) => {
    child!.once('error', () => resolve(1));
    child!.once('exit', (code) => resolve(code ?? 1));
  });
} catch {
  console.error('Local E2E fixture setup failed');
} finally {
  try {
    if (web) await new Promise<void>((resolve) => web!.httpServer.close(() => resolve()));
    if (signal) await signal.close();
  } finally {
    if (containerCreated) spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    if (outputDir) await rm(outputDir, { recursive: true, force: true });
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
process.exitCode = exitCode;
