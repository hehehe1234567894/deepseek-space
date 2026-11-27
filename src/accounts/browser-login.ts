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

export async function scanBrowserLogin(
  platform: BrowserAccountPlatform,
  page: Page,
  onQr: (image: Buffer) => void,
  signal: AbortSignal,
): Promise<BrowserLoginResult> {
  const url = BROWSER_LOGIN_URLS[platform]
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 })
  const signedIn = async () => hasLoginCookies(platform, await page.context().cookies([url]))
  if (await signedIn()) return 'saved'
  const challenged = async () => /验证码|安全验证|异常访问|请完成验证|人机验证|verify|captcha/i.test(await page.title())
  if (await challenged()) return 'challenge'
  if (platform === 'douyin') {
    await page.getByText('登录', { exact: true }).first().click({ timeout: 4000 }).catch(() => undefined)
    const qrTab = page.getByText('扫码登录', { exact: true }).first()
    if (await qrTab.isVisible().catch(() => false)) await qrTab.click({ timeout: 1500 }).catch(() => undefined)
  }

  const deadline = Date.now() + 150_000
  let lastQr: Buffer | undefined
  while (!signal.aborted && Date.now() < deadline) {
    if (await signedIn()) return 'saved'
    const location = new URL(page.url())
    const home = new URL(url)
    if (location.protocol !== 'https:' || location.hostname !== home.hostname || await challenged()) return 'challenge'
    const qr = page.locator(qrSelectors[platform]).first()
    if (await qr.isVisible().catch(() => false)) {
      const bounds = await qr.boundingBox({ timeout: 1500 }).catch(() => null)
      if (bounds && bounds.width >= 85 && bounds.width <= 310 && Math.abs(bounds.width - bounds.height) < 30) {
        if (platform === 'douyin' && !(await qr.evaluate((element) =>
          /扫码|扫一扫|二维码/.test(element.closest('[role="dialog"], [class*="login" i]')?.textContent ?? ''),
        ).catch(() => false))) return 'unavailable'
        const image = await qr.screenshot({ type: 'png', timeout: 2500 }).catch(() => null)
        if (image && !signal.aborted && !lastQr?.equals(image)) {
          lastQr = image
          onQr(image)
        }
      }
    }
    if (!lastQr && Date.now() - (deadline - 150_000) > 15_000) return 'unavailable'
    await pause(1500, undefined, { signal })
  }
  return 'expired'
}
