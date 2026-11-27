import fs from 'node:fs'
import path from 'node:path'
import { chromium, type BrowserContext, type Cookie, type Page } from 'playwright-core'
import { createLogger } from '../logger.js'
import type { BrowserConfig, PlatformId } from '../types.js'

const logger = createLogger('browser')

export interface ChallengeDetectionResult {
  blocked: boolean
  kind: 'none' | 'login_required' | 'challenge_detected'
  reason?: string
}

export const PLATFORM_HOME_URLS: Record<PlatformId, string> = {
  bilibili: 'https://www.bilibili.com',
  douyin: 'https://www.douyin.com',
  qq: 'https://user.qzone.qq.com',
  wecom: 'https://work.weixin.qq.com',
}

export type BrowserContextLauncher = (
  userDataDir: string,
  options: Parameters<typeof chromium.launchPersistentContext>[1],
) => Promise<BrowserContext>

const exitCleanups = new Set<() => void>()
let exitHookRegistered = false

function registerExitCleanup(fn: () => void): void {
  exitCleanups.add(fn)
  if (!exitHookRegistered) {
    exitHookRegistered = true
    process.once('exit', () => {
      for (const cleanup of exitCleanups) {
        try {
          cleanup()
        } catch {
          // Best-effort lock cleanup on exit
        }
      }
    })
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export class BrowserManager {
  private readonly contexts = new Map<PlatformId, BrowserContext>()
  private readonly queues = new Map<PlatformId, Promise<void>>()
  private readonly ownedLocks = new Set<PlatformId>()
  private readonly launcher: BrowserContextLauncher
  private readonly lockTimeoutMs: number
  private readonly cleanupHook: () => void

  constructor(
    private readonly profilesDir: string,
    private readonly config: BrowserConfig,
    launcher?: BrowserContextLauncher,
    opts?: { lockTimeoutMs?: number },
  ) {
    this.launcher =
      launcher ??
      ((userDataDir, options) => chromium.launchPersistentContext(userDataDir, options))
    this.lockTimeoutMs = opts?.lockTimeoutMs ?? 10_000
    this.cleanupHook = () => {
      for (const platform of Array.from(this.ownedLocks)) {
        this.releaseProfileLock(platform)
      }
    }
    registerExitCleanup(this.cleanupHook)
  }

  getProfileDir(platform: PlatformId): string {
    return path.join(this.profilesDir, platform)
  }

  getLockPath(platform: PlatformId): string {
    return path.join(this.profilesDir, `.${platform}.lock`)
  }

  private async acquireProfileLock(
    platform: PlatformId,
    timeoutMs: number = this.lockTimeoutMs,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted()
    if (this.ownedLocks.has(platform)) return
    fs.mkdirSync(this.profilesDir, { recursive: true })
    const lockPath = this.getLockPath(platform)
    const deadline = Date.now() + Math.max(50, timeoutMs)

    while (true) {
      signal?.throwIfAborted()
      try {
        const fd = fs.openSync(lockPath, 'wx')
        try {
          fs.writeFileSync(
            fd,
            JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
            'utf8',
          )
        } finally {
          fs.closeSync(fd)
        }
        this.ownedLocks.add(platform)
        return
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw err
        }
        let holderPid: number | undefined
        try {
          const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid?: number }
          holderPid = parsed.pid
        } catch {
          // Malformed or racing lock file
        }
        if (typeof holderPid === 'number' && !isProcessAlive(holderPid)) {
          fs.rmSync(lockPath, { force: true })
          continue
        }
        if (Date.now() >= deadline) {
          throw new Error(
            `${platform} 浏览器登录配置正被另一进程占用 (PID=${holderPid ?? 'unknown'})，请关闭占用进程或稍后重试。`,
          )
        }
        await new Promise((resolve) => setTimeout(resolve, 60))
      }
    }
  }

  private releaseProfileLock(platform: PlatformId): void {
    if (!this.ownedLocks.has(platform)) return
    this.ownedLocks.delete(platform)
    const lockPath = this.getLockPath(platform)
    try {
      const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { pid?: number }
      if (parsed.pid === undefined || parsed.pid === process.pid) {
        fs.rmSync(lockPath, { force: true })
      }
    } catch {
      fs.rmSync(lockPath, { force: true })
    }
  }

  hasProfileData(platform: PlatformId): boolean {
    const dir = this.getProfileDir(platform)
    if (!fs.existsSync(dir)) return false
    try {
      return fs.readdirSync(dir).length > 0
    } catch {
      return false
    }
  }

  private async enqueue<T>(platform: PlatformId, task: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(platform) ?? Promise.resolve()
    let release!: () => void
    const next = new Promise<void>((resolve) => {
      release = resolve
    })
    this.queues.set(platform, prev.then(() => next))
    await prev
    try {
      return await task()
    } finally {
      release()
    }
  }

  async getContext(platform: PlatformId, headlessOverride?: boolean): Promise<BrowserContext> {
    const existing = this.contexts.get(platform)
    if (existing && headlessOverride === undefined) {
      return existing
    }
    if (existing && headlessOverride !== undefined) {
      await existing.close().catch(() => undefined)
      this.contexts.delete(platform)
    }

    const userDataDir = this.getProfileDir(platform)
    fs.mkdirSync(userDataDir, { recursive: true })

    const headless = headlessOverride ?? this.config.headless
    const launchOptions: Parameters<typeof chromium.launchPersistentContext>[1] = {
      headless,
      timeout: 20_000,
      slowMo: this.config.slowMoMs,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      viewport: { width: 1366, height: 860 },
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-sandbox',
      ],
    }

    if (this.config.executablePath && fs.existsSync(this.config.executablePath)) {
      launchOptions.executablePath = this.config.executablePath
    }

    const ctx = await this.launcher(userDataDir, launchOptions)
    ctx.on('close', () => {
      if (this.contexts.get(platform) === ctx) {
        this.contexts.delete(platform)
      }
    })
    this.contexts.set(platform, ctx)
    return ctx
  }

  private withLockedContext<T>(
    platform: PlatformId,
    work: (context: BrowserContext) => Promise<T>,
    headlessOverride?: boolean,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.enqueue(platform, async () => {
      await this.acquireProfileLock(platform, this.lockTimeoutMs, signal)
      try {
        const ctx = await this.getContext(platform, headlessOverride)
        const cancel = () => { void ctx.close().catch(() => undefined) }
        signal?.addEventListener('abort', cancel, { once: true })
        try {
          signal?.throwIfAborted()
          return await work(ctx)
        } finally {
          signal?.removeEventListener('abort', cancel)
        }
      } finally {
        await this.closePlatform(platform)
      }
    })
  }

  async withPage<T>(
    platform: PlatformId,
    fn: (page: Page) => Promise<T>,
    headlessOverride?: boolean,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.withLockedContext(platform, async (ctx) => {
      const page = await ctx.newPage()
      page.setDefaultTimeout(20_000)
      try {
        return await fn(page)
      } finally {
        await page.close().catch(() => undefined)
      }
    }, headlessOverride, signal)
  }

  async getCookies(platform: PlatformId, urls: string[], signal?: AbortSignal, headlessOverride?: boolean): Promise<Cookie[]> {
    return this.withLockedContext(platform, (ctx) => ctx.cookies(urls), headlessOverride, signal)
  }

  /**
   * Opens a visible browser window for manual login / QR scan by the owner.
   * Never attempts to solve or bypass CAPTCHAs programmatically.
   */
  async openForLogin(
    platform: PlatformId,
    url: string = PLATFORM_HOME_URLS[platform],
    waitForClose?: Promise<void>,
    onOpened?: () => void,
    signal?: AbortSignal,
  ): Promise<void> {
    logger.info(`Opening visible Chrome window for ${platform} login`, { url })
    return this.withLockedContext(platform, async (ctx) => {
      const closed = new Promise<void>((resolve) => ctx.once('close', () => resolve()))
      const page = ctx.pages()[0] ?? (await ctx.newPage())
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 })
      onOpened?.()
      await (waitForClose ?? closed)
    }, false, signal)
  }

  async detectChallenge(page: Page, platform: PlatformId): Promise<ChallengeDetectionResult> {
    const url = page.url()
    const pageTitle = await page.title().catch(() => '')
    const bodySnippet = await page
      .evaluate(() => {
        const text = (document.body?.innerText ?? '').slice(0, 1200)
        const iframeSrcs = Array.from(document.querySelectorAll('iframe'))
          .map((f) => f.getAttribute('src') ?? '')
          .filter((src) => /captcha|verify|rmc/i.test(src))
          .join(' ')
        return `${text} ${iframeSrcs}`.trim()
      })
      .catch(() => '')

    return classifyPageChallenge(url, bodySnippet, platform, pageTitle)
  }

  async closePlatform(platform: PlatformId): Promise<void> {
    const ctx = this.contexts.get(platform)
    if (ctx) {
      this.contexts.delete(platform)
      await ctx.close().catch(() => undefined)
    }
    this.releaseProfileLock(platform)
  }

  async closeAll(): Promise<void> {
    const entries = Array.from(this.contexts.entries())
    this.contexts.clear()
    await Promise.all(entries.map(([, ctx]) => ctx.close().catch(() => undefined)))
    for (const platform of Array.from(this.ownedLocks)) {
      this.releaseProfileLock(platform)
    }
    exitCleanups.delete(this.cleanupHook)
  }
}

export function classifyPageChallenge(
  url: string,
  bodyText: string,
  platform: PlatformId,
  pageTitle = '',
): ChallengeDetectionResult {
  const lowerUrl = url.toLowerCase()
  const lowerBody = bodyText.toLowerCase()
  const lowerTitle = pageTitle.toLowerCase()
  const combined = `${lowerTitle} ${lowerBody}`

  if (
    combined.includes('验证码') ||
    combined.includes('滑块') ||
    combined.includes('拖动滑块') ||
    combined.includes('安全验证') ||
    combined.includes('人机验证') ||
    combined.includes('captcha') ||
    combined.includes('rmc-nocaptcha') ||
    lowerUrl.includes('captcha') ||
    lowerUrl.includes('verify')
  ) {
    return {
      blocked: true,
      kind: 'challenge_detected',
      reason: `${platform} 触发了安全验证/验证码，需真人处理，不自动绕过。`,
    }
  }

  if (
    lowerUrl.includes('passport.bilibili.com') ||
    lowerUrl.includes('xlogin.ptlogin2.qq.com') ||
    (platform === 'douyin' &&
      (combined.includes('扫码登录') ||
        combined.includes('登录后即可') ||
        combined.includes('手机号登录') ||
        lowerTitle.includes('登录'))) ||
    (platform === 'qq' && combined.includes('扫码登录'))
  ) {
    return {
      blocked: true,
      kind: 'login_required',
      reason: `${platform} 当前未登录或登录态已失效，请运行 npm run login -- ${platform} 完成扫码登录。`,
    }
  }

  return { blocked: false, kind: 'none' }
}
