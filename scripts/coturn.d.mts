export const coturnImage: string;
export function freePort(host: string): Promise<number>;
export function startCoturn(options: {
  name: string;
  label: string;
  listeningIp: string;
  advertisedIp?: string;
  port: number;
  secret: string;
  realm: string;
  log?: boolean;
  stderr?: 'ignore' | 'inherit';
}): boolean;
