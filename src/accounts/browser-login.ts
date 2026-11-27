import { setTimeout as pause } from 'node:timers/promises'
import type { Cookie, Page } from 'playwright-core'

export type BrowserAccountPlatform = 'bilibili' | 'douyin'
export type BrowserLoginResult = 'saved' | 'challenge' | 'expired' | 'unavailable'

export const BROWSER_LOGIN_URLS: Record<BrowserAccountPlatform, string> = {
  bilibili: 'https://passport.bilibili.com/login',
  douyin: 'https://www.douyin.com/',
}

export function hasLoginCookies(platform: BrowserAccountPlatform, cookies: readonly Cookie[]): boolean {
  const names = new Set(cookies.filter(({ value, expires }) =>
    value && (expires === -1 || expires * 1000 > Date.now()),
  ).map(({ name }) => name))
  return platform === 'bilibili' ? names.has('SESSDATA') && names.has('bili_jct')
    : names.has('sessionid') || names.has('sessionid_ss')
}

const qrSelectors: Record<BrowserAccountPlatform, string> = {
  bilibili: '.login-scan__qrcode img',
  douyin: 'img[alt*="扫码"], img[alt*="二维码"], [class*="qrcode" i] canvas, [class*="qrcode" i] img',
}

type ManualVerification = {
  onRequired: () => void
  confirmed: () => boolean
}

export async function scanBrowserLogin(
  platform: BrowserAccountPlatform,
  page: Page,
  onQr: (image: Buffer) => void,
  signal: AbortSignal,
  manualVerification?: ManualVerification,
): Promise<BrowserLoginResult> {
  const url = BROWSER_LOGIN_URLS[platform]
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 })
  const signedIn = async () => hasLoginCookies(platform, await page.context().cookies([url]))
  if (!manualVerification && await signedIn()) return 'saved'
  const challenged = async () => /验证码|安全验证|异常访问|请完成验证|人机验证|verify|captcha/i.test(await page.title())
  const initialChallenge = await challenged()
  if (initialChallenge && !manualVerification) return 'challenge'
  if (platform === 'douyin' && !initialChallenge) {
    await page.getByText('登录', { exact: true }).first().click({ timeout: 4000 }).catch(() => undefined)
    const qrTab = page.getByText('扫码登录', { exact: true }).first()
    if (await qrTab.isVisible().catch(() => false)) await qrTab.click({ timeout: 1500 }).catch(() => undefined)
  }

  const startedAt = Date.now()
  let deadline = startedAt + (manualVerification ? 600_000 : 150_000)
  let waitingForVerification = false
  const requireVerification = () => {
    if (waitingForVerification) return
    waitingForVerification = true
    deadline = Date.now() + 10 * 60_000
    manualVerification?.onRequired()
  }
  let lastQr: Buffer | undefined
  while (!signal.aborted && Date.now() < deadline) {
    const hasSession = await signedIn()
    if (!manualVerification && hasSession) return 'saved'
    const location = new URL(page.url())
    const home = new URL(url)
    const officialHost = location.hostname === home.hostname ||
      (platform === 'douyin' && location.hostname.endsWith('.douyin.com'))
    if (location.protocol !== 'https:' || !officialHost) {
      if (!manualVerification) return 'challenge'
      requireVerification()
      await pause(1500, undefined, { signal })
      continue
    }
    const challenge = await challenged()
    if (!manualVerification && challenge) return 'challenge'
    const qr = page.locator(qrSelectors[platform]).first()
    const qrVisible = await qr.isVisible().catch(() => false)
    if (manualVerification) {
      const awaitingCode = (waitingForVerification || hasSession || Boolean(lastQr)) &&
        await page.getByText(/短信验证码|手机验证码|验证手机号|请完成安全验证/).first().isVisible().catch(() => false)
      if (challenge || awaitingCode || hasSession || (!qrVisible && (lastQr || Date.now() - startedAt > 15_000))) {
        requireVerification()
      }
      if (waitingForVerification) {
        if (hasSession && !challenge && !awaitingCode && manualVerification.confirmed()) return 'saved'
        await pause(1500, undefined, { signal })
        continue
      }
    }
    if (qrVisible) {
      const bounds = await qr.boundingBox({ timeout: 1500 }).catch(() => null)
      if (bounds && bounds.width >= 85 && bounds.width <= 310 && Math.abs(bounds.width - bounds.height) < 30) {
        if (platform === 'douyin' && !(await qr.evaluate((element) =>
          /扫码|扫一扫|二维码/.test(element.closest('[role="dialog"], [class*="login" i]')?.textContent ?? ''),
        ).catch(() => false))) {
          if (!manualVerification) return 'unavailable'
          requireVerification()
          continue
        }
        const image = await qr.screenshot({ type: 'png', timeout: 2500 }).catch(() => null)
        if (image && !signal.aborted && !lastQr?.equals(image)) {
          lastQr = image
          onQr(image)
        }
      }
    }
    if (!manualVerification && !lastQr && Date.now() - startedAt > 15_000) return 'unavailable'
    await pause(1500, undefined, { signal })
  }
  return 'expired'
}
