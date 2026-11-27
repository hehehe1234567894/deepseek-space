import { BrowserManager, PLATFORM_HOME_URLS } from '../browser/browser-manager.js'
import { loadAppConfig } from '../config.js'
import { issueQqPairing, readDialogueSending, saveAccountSettings, savePanelContacts, saveReplyPreferences, withQqPanelGrant, type AccountPlatform } from './account-settings.js'

import { hasLoginCookies, scanBrowserLogin, type BrowserAccountPlatform } from './browser-login.js'
import { CompanionPanel } from './companion-panel.js'
import { localOneBotAddress, readOneBotLogin } from './onebot-status.js'
import { WeixinBinding } from './weixin-binding.js'
type LoginStatus = 'unverified' | 'opening' | 'manual' | 'checking' | 'timeout' | 'closed' | 'saved' | 'missing' | 'unavailable' | 'challenge' | 'expired' | 'scan' | 'verifying'
type LoginBrowser = Pick<BrowserManager, 'openForLogin' | 'getCookies' | 'closeAll' | 'withPage'> &
  Partial<Pick<BrowserManager, 'hasProfileData'>>
type RemoteScan = { abort: AbortController; image?: Buffer; version: number; confirmed: boolean }
const CHECK_TIMEOUT_MS = 20_000
const OPEN_TIMEOUT_MS = 45_000

export class AccountSetup {
  readonly weixin: WeixinBinding
  readonly companion: CompanionPanel
  private browser: LoginBrowser | undefined
  private readonly logins = new Map<BrowserAccountPlatform, LoginStatus>()
  private readonly checks = new Map<BrowserAccountPlatform, AbortController>()
  private readonly manualLogins = new Map<BrowserAccountPlatform, AbortController>()
  private readonly scans = new Map<BrowserAccountPlatform, RemoteScan>()
  private oneBotProbe?: { address: string; token: string; expiresAt: number; result: Promise<boolean> }
  private nextQrVersion = 0

  constructor(private readonly configPath: string, browser?: LoginBrowser, weixin?: WeixinBinding) {
    this.browser = browser
    this.weixin = weixin ?? new WeixinBinding(configPath)
    this.companion = new CompanionPanel(configPath)
  }

  private getBrowser(): LoginBrowser {
    if (!this.browser) {
      const config = loadAppConfig(this.configPath)
      this.browser = new BrowserManager(config.storage.browserProfilesDir, config.browser)
    }
    return this.browser
  }

  status(config = loadAppConfig(this.configPath)) {
    const { qq, douyin, bilibili, wecom } = config.platforms
    const { channels } = config.owner
    return {
      qq: {
        mode: qq.mode,
        officialReady: qq.mode === 'official_v2' && Boolean(qq.officialAppId && qq.officialClientSecret && qq.officialWebhookPort),
        ownerConfigured: Boolean(channels.qq.trim()),
        oneBotConfigured: qq.mode === 'onebot_v11' &&
          Boolean(qq.onebotHttpUrl || qq.onebotWsUrl || (qq.onebotReverseWsPort ?? 0) > 0),
        oneBotReversePort: qq.mode === 'onebot_v11' ? qq.onebotReverseWsPort : undefined,
        tokenConfigured: Boolean(qq.onebotAccessToken),
      },
      bilibili: {
        ownerConfigured: Boolean(channels.bilibiliUid.trim()),
        login: this.logins.get('bilibili') ?? 'unverified', qrVersion: this.scans.get('bilibili')?.version,
        remoteLoginActive: this.scans.get('bilibili')?.abort.signal.aborted === false,
      },
      douyin: {
        ownerConfigured: Boolean(channels.douyinUid.trim() || channels.douyinName.trim()),
        login: this.logins.get('douyin') ?? 'unverified', qrVersion: this.scans.get('douyin')?.version,
        remoteLoginActive: this.scans.get('douyin')?.abort.signal.aborted === false,
      },
      wechat: { ...this.weixin.status(), enterpriseConfigured: wecom.enabled && Boolean(wecom.corpId && wecom.agentId) },
    }
  }

  async liveStatus() {
    const config = loadAppConfig(this.configPath)
    for (const platform of ['bilibili', 'douyin'] as const) {
      if (!this.logins.has(platform)) {
        void this.verify(platform, config).catch(() => {
          if (!this.logins.has(platform)) this.logins.set(platform, 'unavailable')
        })
      }
    }
    const { qq } = config.platforms
    const address = qq.mode === 'onebot_v11' ? localOneBotAddress(qq.onebotWsUrl) : undefined
    let connection: 'online' | 'unreachable' | 'unchecked' = 'unchecked'
    if (address) {
      const token = qq.onebotAccessToken
      const previous = this.oneBotProbe
      const now = Date.now()
      const probe = previous?.address === address.href && previous.token === token && now < previous.expiresAt
        ? previous
        : { address: address.href, token, expiresAt: now + 5_000, result: readOneBotLogin(address, token) }
      this.oneBotProbe = probe
      connection = await probe.result ? 'online' : 'unreachable'
    }
    const state = this.status(config)
    const owner = config.owner.channels
    return {
      ...state,
      qq: {
        ...state.qq,
        connection,
        oneBotAddress: address?.href ?? '',
        oneBotAddressEditable: qq.mode === 'onebot_v11' && (!qq.onebotWsUrl || Boolean(address)),
      },
      bilibili: { ...state.bilibili, ownerUid: owner.bilibiliUid },
      douyin: { ...state.douyin, ownerUid: owner.douyinUid, ownerName: owner.douyinName },
      stickers: Object.keys(config.stickers ?? {}).map((id) => ({ id, label: config.stickerLabels?.[id] ?? id })),
    }
  }

  saveContacts(platform: AccountPlatform, fields: Record<string, unknown>) {
    return savePanelContacts(this.configPath, platform, fields, loadAppConfig(this.configPath).platforms.qq)
  }

  save(platform: AccountPlatform, fields: Record<string, unknown>): boolean {
    return saveAccountSettings(this.configPath, platform, fields)
  }

  preferences() {
    const { mode, allowMultiMessage, typingEnabled, inboundDebounceMs } = loadAppConfig(this.configPath).rhythm
    return {
      reply: { mode, allowMultiMessage, typingEnabled, inboundDebounceMs },
      dialogueSending: readDialogueSending(this.configPath).enabled,
    }
  }

  savePreferences(fields: Record<string, unknown>): void {
    saveReplyPreferences(this.configPath, fields)
  }

  pairQq() {
    const { qq } = loadAppConfig(this.configPath).platforms
    if (qq.mode !== 'official_v2' || !qq.officialAppId || !qq.officialClientSecret || !qq.officialWebhookPort) return null
    return issueQqPairing(this.configPath, qq.officialAppId)
  }

  saveQqFromPanel(fields: Record<string, unknown>) {
    const { setupCode, ...settings } = fields
    return withQqPanelGrant(this.configPath, setupCode, () => this.save('qq', settings))
  }

  pairQqFromPanel(setupCode: unknown) {
    return withQqPanelGrant(this.configPath, setupCode, () => this.pairQq())
  }

  private browserBusy(platform: BrowserAccountPlatform): boolean {
    return this.manualLogins.has(platform) || this.scans.has(platform) || this.checks.has(platform)
  }

  private watchBrowserOpening(platform: BrowserAccountPlatform, abort: AbortController): NodeJS.Timeout {
    return setTimeout(() => {
      if (this.logins.get(platform) !== 'opening' || abort.signal.aborted) return
      this.logins.set(platform, 'timeout')
      abort.abort()
    }, OPEN_TIMEOUT_MS).unref()
  }

  startLogin(platform: BrowserAccountPlatform): boolean {
    if (this.browserBusy(platform)) return false
    const abort = new AbortController()
    this.manualLogins.set(platform, abort)
    this.logins.set(platform, 'opening')
    const timer = this.watchBrowserOpening(platform, abort)
    void (async () => {
      try {
        await this.getBrowser().openForLogin(platform, PLATFORM_HOME_URLS[platform], undefined, () => {
          clearTimeout(timer)
          if (!abort.signal.aborted) this.logins.set(platform, 'manual')
        }, abort.signal)
        if (this.logins.get(platform) !== 'timeout') this.logins.set(platform, 'closed')
      } catch {
        if (this.logins.get(platform) !== 'timeout') {
          this.logins.set(platform, abort.signal.aborted ? 'closed' : 'unavailable')
        }
      } finally {
        clearTimeout(timer)
        this.manualLogins.delete(platform)
      }
    })()
    return true
  }

  startRemoteLogin(platform: BrowserAccountPlatform): boolean {
    if (this.browserBusy(platform)) return false
    const scan: RemoteScan = { abort: new AbortController(), version: 0, confirmed: false }
    this.scans.set(platform, scan)
    this.logins.set(platform, 'opening')
    const timer = this.watchBrowserOpening(platform, scan.abort)
    void (async () => {
      try {
        const result = await this.getBrowser().withPage(platform, (page) =>
          scanBrowserLogin(platform, page, (image) => {
            if (scan.abort.signal.aborted) return
            scan.image = image
            scan.version = ++this.nextQrVersion
            this.logins.set(platform, 'scan')
          }, scan.abort.signal, platform === 'douyin' ? {
            confirmed: () => scan.confirmed,
            onRequired: () => {
              if (scan.abort.signal.aborted) return
              scan.image = undefined
              this.logins.set(platform, 'verifying')
            },
          } : undefined), platform === 'bilibili', scan.abort.signal)
        if (this.logins.get(platform) !== 'timeout') {
          this.logins.set(platform, scan.abort.signal.aborted ? 'closed' : result)
        }
      } catch {
        if (this.logins.get(platform) !== 'timeout') {
          this.logins.set(platform, scan.abort.signal.aborted ? 'closed' : 'unavailable')
        }
      } finally {
        clearTimeout(timer)
        this.scans.delete(platform)
      }
    })()
    return true
  }

  loginQr(platform: BrowserAccountPlatform): Buffer | undefined {
    const scan = this.scans.get(platform)
    return scan?.abort.signal.aborted ? undefined : scan?.image
  }

  cancelRemoteLogin(platform: BrowserAccountPlatform): void {
    this.scans.get(platform)?.abort.abort()
  }

  confirmDouyinLogin(): boolean {
    const scan = this.scans.get('douyin')
    if (!scan || scan.abort.signal.aborted || this.logins.get('douyin') !== 'verifying') return false
    scan.confirmed = true
    return true
  }

  async verify(platform: BrowserAccountPlatform, cfg = loadAppConfig(this.configPath)): Promise<LoginStatus> {
    if (this.browserBusy(platform)) return this.logins.get(platform) ?? 'opening'
    if (platform === 'bilibili' && cfg.platforms.bilibili.sessdata && cfg.platforms.bilibili.biliJct) {
      this.logins.set(platform, 'saved')
      return 'saved'
    }
    const browser = this.getBrowser()
    if (browser.hasProfileData?.(platform) === false) {
      this.logins.set(platform, 'missing')
      return 'missing'
    }
    const abort = new AbortController()
    this.checks.set(platform, abort)
    this.logins.set(platform, 'checking')
    const ended = new Promise<LoginStatus>((resolve) => {
      abort.signal.addEventListener('abort', () => resolve('timeout'), { once: true })
    })
    const timer = setTimeout(() => abort.abort(), CHECK_TIMEOUT_MS)
    try {
      const cookies = browser.getCookies(platform, [PLATFORM_HOME_URLS[platform]], abort.signal, true)
      const result = await Promise.race([ended, cookies.then<LoginStatus>((value) =>
        hasLoginCookies(platform, value) ? 'saved' : 'missing',
      )])
      this.logins.set(platform, result)
      return result
    } catch {
      const result = abort.signal.aborted ? 'timeout' : 'unavailable'
      this.logins.set(platform, result)
      return result
    } finally {
      clearTimeout(timer)
      this.checks.delete(platform)
    }
  }

  async close(): Promise<void> {
    this.weixin.cancel()
    this.companion.close()
    for (const platform of this.scans.keys()) this.cancelRemoteLogin(platform)
    for (const abort of this.manualLogins.values()) abort.abort()
    for (const abort of this.checks.values()) abort.abort()
    await this.browser?.closeAll()
  }
}
