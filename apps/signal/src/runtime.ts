import { createCloudflareTurnIssuer } from './turn';
import type { SignalServerOptions } from './index';

export interface SignalRuntime {
  readonly host: string;
  readonly port: number;
  readonly options: SignalServerOptions;
}

export function signalOptionsFromEnv(env: NodeJS.ProcessEnv): SignalRuntime {
  const production = env.SIGNAL_ENV === 'production';
  const localUrls = env.TURN_LOCAL_URLS;
  const localSecret = env.TURN_LOCAL_SHARED_SECRET;
  const keyId = env.TURN_KEY_ID;
  const keySecret = env.TURN_KEY_API_TOKEN;
  const hasLocal = localUrls !== undefined || localSecret !== undefined;
  const hasCloudflare = keyId !== undefined || keySecret !== undefined;
  const origin = production ? env.SIGNAL_ORIGIN : (env.SIGNAL_ORIGIN ?? 'http://localhost:5173');
  const port = env.PORT === undefined ? 8787 : Number(env.PORT);
  const host = env.SIGNAL_HOST ?? '127.0.0.1';
  let validOrigin = false;
  try {
    const parsedOrigin = new URL(origin ?? '');
    validOrigin =
      parsedOrigin.origin === origin &&
      parsedOrigin.username === '' &&
      parsedOrigin.password === '' &&
      (production ? parsedOrigin.protocol === 'https:' : ['http:', 'https:'].includes(parsedOrigin.protocol));
  } catch {
    // The safe configuration error below intentionally does not echo input.
  }

  if (
    !validOrigin ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    !/^(?:127\.0\.0\.1|0\.0\.0\.0|::1)$/u.test(host) ||
    hasLocal === hasCloudflare ||
    (production && (!hasCloudflare || hasLocal)) ||
    (hasLocal && (!localUrls || !localSecret)) ||
    (hasCloudflare && (!keyId || !keySecret))
  ) {
    throw new Error('Invalid signal configuration');
  }

  return {
    host,
    port,
    options: {
      origin,
      ...(hasLocal
        ? { turn: { urls: localUrls!.split(',').map((url) => url.trim()), sharedSecret: localSecret! } }
        : {
            turnIssuer: createCloudflareTurnIssuer({
              keyId: keyId!,
              keySecret: keySecret!,
            }),
          }),
    },
  };
}
