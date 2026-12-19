import { createSignalServer } from './index';
import { signalOptionsFromEnv } from './runtime';

let runtime: ReturnType<typeof signalOptionsFromEnv> | undefined;
try {
  runtime = signalOptionsFromEnv(process.env);
} catch {
  process.stderr.write('Invalid signal configuration\n');
  process.exitCode = 1;
}

if (runtime) {
  const signal = createSignalServer(runtime.options);
  void signal.listen(runtime.port, runtime.host).catch(() => {
    process.stderr.write('Signal server failed to start\n');
    process.exitCode = 1;
  });

  const shutdown = (): void => {
    void signal.close().catch(() => {
      process.exitCode = 1;
    });
  };
  // Totals once a minute, so the server can be sized from numbers. Counts
  // only: no addresses, room IDs or anything else about who.
  const mb = (bytes: number): number => Math.round(bytes / 1024 / 1024);
  const usageLog = setInterval(() => {
    const usage = signal.usage();
    const memory = process.memoryUsage();
    process.stdout.write(
      `${JSON.stringify({
        usage: 'signal',
        connections: usage.connections,
        rooms: usage.rooms,
        members: usage.members,
        images: usage.images,
        imageMb: mb(usage.imageBytes),
        rssMb: mb(memory.rss),
        heapMb: mb(memory.heapUsed),
      })}\n`,
    );
  }, 60_000);
  usageLog.unref();

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
