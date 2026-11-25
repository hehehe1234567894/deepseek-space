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
}

export type BrowserContextLauncher = (
  userDataDir: string,
  options: Parameters<typeof chromium.launchPersistentContext>[1],
) => Promise<BrowserContext>

export class BrowserManager {
  private readonly contexts = new Map<PlatformId, BrowserContext>()
  private readonly queues = new Map<PlatformId, Promise<void>>()
  private readonly launcher: BrowserContextLauncher

  constructor(
    private readonly profilesDir: string,
    private readonly config: BrowserConfig,
    launcher?: BrowserContextLauncher,
  ) {
    this.launcher =
      launcher ??
      ((userDataDir, options) => chromium.launchPersistentContext(userDataDir, options))
  }

  getProfileDir(platform: PlatformId): string {
    return path.join(this.profilesDir, platform)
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

  async withPage<T>(platform: PlatformId, fn: (page: Page) => Promise<T>): Promise<T> {
    return this.enqueue(platform, async () => {
      const ctx = await this.getContext(platform)
      const page = await ctx.newPage()
      page.setDefaultTimeout(20_000)
      try {
        return await fn(page)
      } finally {
        await page.close().catch(() => undefined)
      }
    })
  }

  async getCookies(platform: PlatformId, urls: string[]): Promise<Cookie[]> {
    return this.enqueue(platform, async () => {
      const ctx = await this.getContext(platform)
      return ctx.cookies(urls)
    })
  }

  /**
   * Opens a visible browser window for manual login / QR scan by the owner.
   * Never attempts to solve or bypass CAPTCHAs programmatically.
   */
  async openForLogin(
    platform: PlatformId,
    url: string = PLATFORM_HOME_URLS[platform],
    waitForClose?: Promise<void>,
  ): Promise<void> {
    logger.info(`Opening visible Chrome window for ${platform} login`, { url })
    const ctx = await this.getContext(platform, false)
    const page = ctx.pages()[0] ?? (await ctx.newPage())
    await page.goto(url, { waitUntil: 'domcontentloaded' })

    if (waitForClose) {
      await waitForClose
    } else {
      await new Promise<void>((resolve) => {
        ctx.once('close', () => resolve())
      })
    }
    await this.closePlatform(platform)
  }

  async detectChallenge(page: Page, platform: PlatformId): Promise<ChallengeDetectionResult> {
    const url = page.url()
    const bodySnippet = await page
      .evaluate(() => (document.body?.innerText ?? '').slice(0, 1200))
      .catch(() => '')

    return classifyPageChallenge(url, bodySnippet, platform)
  }

  async closePlatform(platform: PlatformId): Promise<void> {
    const ctx = this.contexts.get(platform)
    if (!ctx) return
    this.contexts.delete(platform)
    await ctx.close().catch(() => undefined)
  }

  async closeAll(): Promise<void> {
    const entries = Array.from(this.contexts.entries())
    this.contexts.clear()
    await Promise.all(entries.map(([, ctx]) => ctx.close().catch(() => undefined)))
  }
}

export function classifyPageChallenge(
  url: string,
  bodyText: string,
  platform: PlatformId,
): ChallengeDetectionResult {
  const lowerUrl = url.toLowerCase()
  const lowerBody = bodyText.toLowerCase()

  if (
    lowerBody.includes('验证码') ||
    lowerBody.includes('滑块') ||
    lowerBody.includes('拖动滑块') ||
    lowerBody.includes('安全验证') ||
    lowerBody.includes('人机验证') ||
    lowerBody.includes('captcha') ||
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
      (lowerBody.includes('扫码登录') ||
        lowerBody.includes('登录后即可') ||
        lowerBody.includes('手机号登录'))) ||
    (platform === 'qq' && lowerBody.includes('扫码登录'))
  ) {
    return {
      blocked: true,
      kind: 'login_required',
      reason: `${platform} 当前未登录或登录态已失效，请运行 npm run login -- ${platform} 完成扫码登录。`,
    }
  }

  return { blocked: false, kind: 'none' }
}
