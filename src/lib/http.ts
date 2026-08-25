import { logger } from './logger.ts';

const log = logger('http');

/**
 * Per-host request spacing. De publieke endpoints hebben rate limits die je
 * stilzwijgend afknijpen; beter zelf afremmen dan 429's opvangen.
 */
const MIN_INTERVAL_MS: Record<string, number> = {
  'api.dexscreener.com': 250,
  'api.rugcheck.xyz': 400,
  'lite-api.jup.ag': 250,
  'public-api.birdeye.so': 400,
  'api.gopluslabs.io': 500,
};
const DEFAULT_INTERVAL_MS = 300;

const lastCall = new Map<string, number>();
const queues = new Map<string, Promise<unknown>>();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function throttle(host: string): Promise<void> {
  const interval = MIN_INTERVAL_MS[host] ?? DEFAULT_INTERVAL_MS;
  const previous = lastCall.get(host) ?? 0;
  const wait = previous + interval - Date.now();
  if (wait > 0) await delay(wait);
  lastCall.set(host, Date.now());
}

export type FetchOptions = {
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  /** 404 betekent bij deze API's meestal "token onbekend", geen fout. */
  allowNotFound?: boolean;
};

/**
 * GET + JSON met per-host throttling, timeout en exponential backoff.
 * Geeft null terug bij 404 (als toegestaan) of wanneer alle retries op zijn.
 */
export async function getJson<T>(url: string, opts: FetchOptions = {}): Promise<T | null> {
  const { headers = {}, timeoutMs = 15_000, retries = 2, allowNotFound = true } = opts;
  const host = new URL(url).host;

  // Serialiseer per host zodat parallelle callers elkaars throttle niet omzeilen.
  const previous = queues.get(host) ?? Promise.resolve();
  const task = previous.then(async () => {
    for (let attempt = 0; attempt <= retries; attempt++) {
      await throttle(host);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          headers: { accept: 'application/json', ...headers },
          signal: controller.signal,
        });
        if (res.status === 404 && allowNotFound) return null;
        if (res.status === 429 || res.status >= 500) {
          const backoff = 500 * 2 ** attempt;
          log.debug(`${res.status} on ${host}, retry in ${backoff}ms`);
          await delay(backoff);
          continue;
        }
        if (!res.ok) {
          log.warn(`${res.status} ${res.statusText} for ${url}`);
          return null;
        }
        return (await res.json()) as T;
      } catch (err) {
        const backoff = 500 * 2 ** attempt;
        if (attempt === retries) {
          log.warn(`request failed: ${url}`, (err as Error).message);
          return null;
        }
        await delay(backoff);
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  });

  queues.set(host, task.catch(() => undefined));
  return task as Promise<T | null>;
}
