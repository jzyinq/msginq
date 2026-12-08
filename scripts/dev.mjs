// Starts the whole local environment: coturn, signaling, and the web app.
// `dev.mjs stop` ends every environment started from this checkout.
// Plain JavaScript on Node built-ins, so it can run before dependencies exist.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { connect, createServer, isIPv4 } from 'node:net';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const root = join(dirname(script), '..');
const containerLabel = `msginq.dev=${root}`;
const processMarker = `MSGINQ_DEV_ROOT=${root}`;
const coturnImage = 'coturn/coturn:4.6.3';
const children = [];
let container;
let stopping = false;

const log = (message) => console.log(`[dev] ${message}`);

async function stop(code) {
  if (stopping) return;
  stopping = true;
  const running = children.filter((child) => child.exitCode === null && child.signalCode === null);
  const exits = running.map((child) => new Promise((resolve) => child.once('exit', resolve)));
  for (const child of running) child.kill('SIGTERM');
  if (container) {
    // Detached, so a repeated Ctrl+C cannot interrupt the container's removal.
    const removal = spawn('docker', ['rm', '-f', container], { stdio: 'ignore', detached: true });
    exits.push(new Promise((resolve) => removal.once('exit', resolve).once('error', resolve)));
  }
  await Promise.race([Promise.all(exits), sleep(10_000)]);
  for (const child of running) child.kill('SIGKILL');
  process.exit(code);
}

function canConnect(port, host) {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    const finish = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.once('connect', () => finish(true)).once('error', () => finish(false));
  });
}

async function freePort(host) {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, host, resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(name, ready) {
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; await sleep(100)) {
    if (stopping || (await ready())) return;
  }
  throw new Error(`${name} did not become ready; see the output above.`);
}

function start(name, args, env, stdin) {
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: [stdin, 'inherit', 'inherit'] });
  children.push(child);
  child.once('error', (error) => {
    console.error(`[dev] Could not start ${name}: ${error.message}`);
    void stop(1);
  });
  child.once('exit', (code) => {
    if (!stopping) log(`${name} exited; stopping everything.`);
    void stop(code ?? 1);
  });
}

function installDependencies() {
  const installed = join(root, 'node_modules/.package-lock.json');
  if (existsSync(installed) && statSync(installed).mtimeMs >= statSync(join(root, 'package-lock.json')).mtimeMs) return;
  log('Installing dependencies...');
  if (spawnSync('npm', ['ci'], { cwd: root, stdio: 'inherit' }).status !== 0) throw new Error('npm ci failed.');
}

// Firefox refuses TURN servers on loopback. Docker's bridge address belongs to
// this machine too, but is not a loopback address and is not on the LAN.
function dockerBridgeAddress() {
  const result = spawnSync('docker', [
    'network', 'inspect', 'bridge', '--format', '{{range .IPAM.Config}}{{println .Gateway}}{{end}}',
  ], { encoding: 'utf8' });
  const address = (result.stdout ?? '').split('\n').map((line) => line.trim()).find((line) => isIPv4(line));
  if (!address) throw new Error("Could not find the IPv4 address of Docker's default bridge network.");
  return address;
}

function startCoturn(name, host, port, secret) {
  // The web port is free, so a container with this name is left from a crash.
  spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
  container = name;
  // Relay sockets stay on loopback, because Docker's NAT rules rewrite traffic
  // sent from the bridge address. Candidates advertise the bridge address.
  const run = spawnSync('docker', [
    'run', '--detach', '--rm', '--name', name, '--label', containerLabel, '--network', 'host',
    coturnImage, '-n', `--listening-ip=${host}`, '--relay-ip=127.0.0.1', `--external-ip=${host}/127.0.0.1`,
    `--listening-port=${port}`, '--min-port=49152', '--max-port=65535',
    '--realm=msginq-dev.invalid', '--use-auth-secret', `--static-auth-secret=${secret}`,
    '--allow-loopback-peers', '--no-cli', '--no-tls', '--no-dtls', '--no-multicast-peers',
  ], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (run.status !== 0) throw new Error('Could not start the coturn container.');
}

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) throw new Error('Node.js 22.12 or later is required.');
  const webPort = Number(process.env.WEB_PORT ?? 5173);
  if (!Number.isInteger(webPort) || webPort < 1 || webPort > 65_535) throw new Error('WEB_PORT must be a port number.');
  const { origin } = new URL(`http://localhost:${webPort}`);
  if (await canConnect(webPort, 'localhost')) {
    throw new Error(`Port ${webPort} is already in use. Stop that process or set WEB_PORT.`);
  }
  if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
    throw new Error('Docker is unavailable. Check that it is installed, running, and usable by your user.');
  }
  installDependencies();

  const turnHost = dockerBridgeAddress();
  const turnPort = await freePort(turnHost);
  const signalPort = await freePort('127.0.0.1');
  const secret = randomBytes(32).toString('hex');
  log('Starting coturn...');
  startCoturn(`msginq-dev-turn-${webPort}`, turnHost, turnPort, secret);
  await waitFor('coturn', () => canConnect(turnPort, turnHost));
  if (stopping) return;

  // Hosted TURN and production settings from the shell must not leak in.
  const env = { ...process.env, MSGINQ_DEV_ROOT: root };
  for (const key of ['TURN_KEY_ID', 'TURN_KEY_API_TOKEN', 'SIGNAL_ENV']) delete env[key];

  log('Starting signaling...');
  start('signaling', ['node_modules/tsx/dist/cli.mjs', 'watch', '--clear-screen=false', 'apps/signal/src/main.ts'], {
    ...env,
    PORT: String(signalPort),
    SIGNAL_HOST: '127.0.0.1',
    SIGNAL_ORIGIN: origin,
    TURN_LOCAL_URLS: `turn:${turnHost}:${turnPort}?transport=udp`,
    TURN_LOCAL_SHARED_SECRET: secret,
  }, 'ignore');
  await waitFor('Signaling', () => fetch(`http://127.0.0.1:${signalPort}/healthz`).then((r) => r.ok, () => false));
  if (stopping) return;

  log('Starting the web app. Press Ctrl+C to stop everything.');
  start('the web app', [
    'node_modules/vite/bin/vite.js', 'apps/web', '--config', 'apps/web/vite.config.ts',
    '--port', String(webPort), '--strictPort', '--clearScreen', 'false', '--open', origin,
  ], { ...env, SIGNAL_PORT: String(signalPort) }, 'inherit');
}

function findProcesses(matches) {
  return readdirSync('/proc').filter((entry) => /^\d+$/u.test(entry)).map(Number).filter((pid) => {
    if (pid === process.pid) return false;
    try {
      return matches(`/proc/${pid}`);
    } catch {
      return false; // Exited meanwhile, or belongs to another user.
    }
  });
}

async function terminate(find) {
  const signalAll = (signal) => {
    for (const pid of find()) {
      try { process.kill(pid, signal); } catch { /* already exited */ }
    }
  };
  const found = find().length > 0;
  signalAll('SIGTERM');
  for (const deadline = Date.now() + 12_000; Date.now() < deadline && find().length > 0;) await sleep(100);
  signalAll('SIGKILL');
  return found;
}

async function stopAll() {
  // The launcher cleans up after itself. The other steps cover a killed one.
  const launcher = await terminate(() => findProcesses((proc) => {
    const argv = readFileSync(`${proc}/cmdline`, 'utf8').split('\0').slice(0, -1);
    return argv.length === 2 && resolvePath(readlinkSync(`${proc}/cwd`), argv[1]) === script;
  }));
  const orphans = await terminate(() => findProcesses((proc) =>
    readFileSync(`${proc}/environ`, 'utf8').split('\0').includes(processMarker)));
  const list = spawnSync('docker', ['ps', '-aq', '--filter', `label=${containerLabel}`], { encoding: 'utf8' });
  if (list.status !== 0) throw new Error('Could not ask Docker for leftover containers.');
  const containers = list.stdout.split('\n').filter(Boolean);
  if (containers.length > 0 && spawnSync('docker', ['rm', '-f', ...containers], { stdio: 'ignore' }).status !== 0) {
    throw new Error('Could not remove the coturn container.');
  }
  log(launcher || orphans || containers.length > 0 ? 'Stopped.' : 'Nothing was running.');
}

const stopRequested = process.argv[2] === 'stop';
if (!stopRequested) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void stop(0));
}
(stopRequested ? stopAll() : main()).catch((error) => {
  console.error(`[dev] ${error.message}`);
  void stop(1);
});
