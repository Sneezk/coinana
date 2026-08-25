const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type LogLevel = keyof typeof LEVELS;

let threshold: number = LEVELS[(process.env.LOG_LEVEL as LogLevel) ?? 'info'] ?? LEVELS.info;

export function setLogLevel(level: LogLevel): void {
  threshold = LEVELS[level];
}

function stamp(): string {
  return new Date().toISOString().slice(11, 19);
}

function emit(level: LogLevel, tag: string, msg: string, extra?: unknown): void {
  if (LEVELS[level] < threshold) return;
  const line = `${stamp()} ${level.toUpperCase().padEnd(5)} [${tag}] ${msg}`;
  const stream = level === 'error' || level === 'warn' ? console.error : console.log;
  if (extra === undefined) stream(line);
  else stream(line, extra);
}

export function logger(tag: string) {
  return {
    debug: (m: string, e?: unknown) => emit('debug', tag, m, e),
    info: (m: string, e?: unknown) => emit('info', tag, m, e),
    warn: (m: string, e?: unknown) => emit('warn', tag, m, e),
    error: (m: string, e?: unknown) => emit('error', tag, m, e),
  };
}
