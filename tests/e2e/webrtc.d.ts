// Every browser exposes RTCStatsReport as a Map-like object, but TypeScript's
// DOM lib only declares its forEach. These declarations exist so the e2e
// probes can read stats the way the platform actually allows.
declare global {
  interface RTCStatsReport {
    get(id: string): Record<string, any> | undefined;
    values(): Iterable<Record<string, any>>;
  }
}

export {};
