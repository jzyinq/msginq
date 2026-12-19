// Local coturn relay for development and browser tests. Plain JavaScript on Node
// built-ins, because scripts/dev.mjs runs it before dependencies are installed.
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';

export const coturnImage = 'coturn/coturn:4.6.3';

export async function freePort(host) {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, host, resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/**
 * Starts a detached coturn container that accepts credentials derived from
 * `secret`. It uses host networking, so relay addresses are real local
 * addresses rather than unreachable Docker bridge addresses. Relay sockets stay
 * on loopback; `advertisedIp`, if given, is announced in their place.
 */
export function startCoturn({
  name,
  label,
  listeningIp,
  advertisedIp,
  port,
  secret,
  realm,
  log = true,
  stderr = 'ignore',
}) {
  const run = spawnSync(
    'docker',
    [
      'run',
      '--detach',
      '--rm',
      '--name',
      name,
      '--label',
      label,
      '--network',
      'host',
      coturnImage,
      '-n',
      `--listening-ip=${listeningIp}`,
      '--relay-ip=127.0.0.1',
      ...(advertisedIp ? [`--external-ip=${advertisedIp}/127.0.0.1`] : []),
      `--listening-port=${port}`,
      '--min-port=49152',
      '--max-port=65535',
      `--realm=${realm}`,
      '--use-auth-secret',
      `--static-auth-secret=${secret}`,
      '--allow-loopback-peers',
      '--no-cli',
      '--no-tls',
      '--no-dtls',
      '--no-multicast-peers',
      ...(log ? [] : ['--no-stdout-log']),
    ],
    { stdio: ['ignore', 'ignore', stderr] },
  );
  return run.status === 0;
}
