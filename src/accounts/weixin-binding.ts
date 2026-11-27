import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { hasWeixinAuthorization, saveWeixinAuthorization } from './account-settings.js'

const { toBuffer } = createRequire(import.meta.url)('qrcode') as {
  toBuffer(payload: string, options: { width: number }): Promise<Buffer>
}

const OFFICIAL_ORIGIN = 'https://ilinkai.weixin.qq.com'
const appHeaders = { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(0x030001) }

function officialOrigin(input: string): string {
  const url = new URL(input)
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.weixin.qq.com') || url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('无效的微信服务地址。')
  }
  return url.origin
}

type BindingState = 'unverified' | 'opening' | 'scan' | 'scanned' | 'pin' | 'saved' | 'expired' | 'unavailable' | 'closed'

export class WeixinBinding {
  private state: BindingState = 'unverified'
  private active?: AbortController
  private pin?: (code: string) => void
  private png?: Buffer
  private version = 0

  constructor(private readonly configPath: string, private readonly request = fetch) {}

  status() {
    const authorized = hasWeixinAuthorization(this.configPath)
    return { authorized, login: authorized ? 'saved' : this.state, qrVersion: this.png ? this.version : undefined }
  }

  start(): boolean {
    if (this.active || hasWeixinAuthorization(this.configPath)) return false
    const controller = new AbortController()
    this.active = controller
    this.state = 'opening'
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)])
    void this.bind(signal).catch(() => {
      this.state = controller.signal.aborted ? 'closed' : signal.aborted ? 'expired' : 'unavailable'
    }).finally(() => {
      this.active = undefined
      this.png = undefined
      this.pin = undefined
    })
    return true
  }

  qr() { return this.active?.signal.aborted ? undefined : this.png }

  cancel() { this.active?.abort() }

  submitPin(input: unknown): boolean {
    if (!this.pin || typeof input !== 'string' || !/^\d{4,8}$/.test(input) || this.active?.signal.aborted) return false
    this.pin(input)
    this.pin = undefined
    return true
  }

  private async json(url: URL, init: RequestInit, signal: AbortSignal): Promise<Record<string, string | undefined>> {
    const response = await this.request(url, { ...init, redirect: 'error', signal })
    if (!response.ok) throw new Error('微信服务暂不可用。')
    const payload: unknown = await response.json()
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('无效的微信响应。')
    return Object.fromEntries(Object.entries(payload).filter(([, value]) => typeof value === 'string'))
  }

  private async bind(signal: AbortSignal): Promise<void> {
    const qr = await this.json(new URL('/ilink/bot/get_bot_qrcode?bot_type=3', OFFICIAL_ORIGIN), {
      method: 'POST',
      headers: { ...appHeaders, 'Content-Type': 'application/json', AuthorizationType: 'ilink_bot_token',
        'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32LE())).toString('base64') },
      body: JSON.stringify({ local_token_list: [] }),
    }, AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
    if (!qr.qrcode || !qr.qrcode_img_content || qr.qrcode_img_content.length > 2000) throw new Error('微信二维码不可用。')
    this.png = await toBuffer(qr.qrcode_img_content, { width: 260 })
    signal.throwIfAborted()
    this.version += 1
    this.state = 'scan'
    let origin = OFFICIAL_ORIGIN
    let code: string | undefined
    while (true) {
      const url = new URL('/ilink/bot/get_qrcode_status', origin)
      url.searchParams.set('qrcode', qr.qrcode)
      if (code) url.searchParams.set('verify_code', code)
      const response = await this.json(url, { headers: appHeaders },
        AbortSignal.any([signal, AbortSignal.timeout(35_000)])).catch(() => undefined)
      signal.throwIfAborted()
      const state = response?.status
      if (state === 'confirmed' && response) {
        const { bot_token: token, ilink_bot_id: botId, ilink_user_id: userId, baseurl } = response
        if (!token || !botId || !userId) throw new Error('微信确认缺少授权。')
        saveWeixinAuthorization(this.configPath, { token, botId, userId, baseUrl: baseurl ? officialOrigin(baseurl) : origin })
        this.state = 'saved'
        return
      }
      if (state === 'verify_code_blocked' || state === 'expired' || state === 'binded_redirect') {
        this.state = 'expired'
        return
      }
      if (state === 'scaned' || state === 'scaned_but_redirect') {
        this.state = 'scanned'
        code = undefined
        if (state === 'scaned_but_redirect' && response?.redirect_host) origin = officialOrigin('https://' + response.redirect_host)
      }
      if (state?.includes('need_verifycode')) {
        this.state = 'pin'
        code = await new Promise<string>((resolve, reject) => {
          const onAbort = () => reject(signal.reason)
          signal.addEventListener('abort', onAbort, { once: true })
          this.pin = (value) => {
            signal.removeEventListener('abort', onAbort)
            this.state = 'scanned'
            resolve(value)
          }
        })
      }
      await pause(1000, undefined, { signal })
    }
  }
}
