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
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
