export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

/**
 * Stderr-only logger so stdout stays exclusively reserved for DeepSeek Harness
 * JSON-RPC traffic when mounted inside `dsh --profile sdk`.
 */
export class Logger {
  private readonly minRank: number

  constructor(
    private readonly scope: string,
    level: LogLevel = (process.env.DSH_SPACE_LOG_LEVEL as LogLevel | undefined) ?? 'info',
  ) {
    this.minRank = LEVEL_RANK[level] ?? LEVEL_RANK.info
  }

  debug(msg: string, meta?: unknown): void {
    this.write('debug', msg, meta)
  }

  info(msg: string, meta?: unknown): void {
    this.write('info', msg, meta)
  }

  warn(msg: string, meta?: unknown): void {
    this.write('warn', msg, meta)
  }

  error(msg: string, meta?: unknown): void {
    this.write('error', msg, meta)
  }

  private write(level: LogLevel, msg: string, meta?: unknown): void {
    if (LEVEL_RANK[level] < this.minRank) return
    const ts = new Date().toISOString()
    const suffix = meta === undefined ? '' : ` ${safeStringify(meta)}`
    process.stderr.write(`[${ts}] [${level.toUpperCase()}] [${this.scope}] ${msg}${suffix}\n`)
  }
}

function safeStringify(value: unknown): string {
  if (value instanceof Error) {
    return `${value.name}: ${value.message}`
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function createLogger(scope: string): Logger {
  return new Logger(scope)
}
