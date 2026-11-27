import { BrowserManager, PLATFORM_HOME_URLS } from '../browser/browser-manager.js'
import { loadAppConfig } from '../config.js'
import { issueQqPairing, readDialogueSending, saveAccountSettings, saveReplyPreferences, withQqPanelGrant, type AccountPlatform } from './account-settings.js'

import { hasLoginCookies, scanBrowserLogin, type BrowserAccountPlatform } from './browser-login.js'
import { WeixinBinding } from './weixin-binding.js'
type LoginStatus = 'unverified' | 'opening' | 'closed' | 'saved' | 'missing' | 'unavailable' | 'challenge' | 'expired' | 'scan'
type LoginBrowser = Pick<BrowserManager, 'openForLogin' | 'getCookies' | 'closeAll' | 'withPage'>

export class AccountSetup {
  readonly weixin: WeixinBinding
  private browser: LoginBrowser | undefined
  private readonly logins = new Map<BrowserAccountPlatform, LoginStatus>()
  private readonly checks = new Set<BrowserAccountPlatform>()
  private readonly scans = new Map<BrowserAccountPlatform, { abort: AbortController; image?: Buffer; version: number }>()
  private nextQrVersion = 0

  constructor(private readonly configPath: string, browser?: LoginBrowser, weixin?: WeixinBinding) {
    this.browser = browser
    this.weixin = weixin ?? new WeixinBinding(configPath)
  }

  private getBrowser(): LoginBrowser {
    if (!this.browser) {
      const config = loadAppConfig(this.configPath)
      this.browser = new BrowserManager(config.storage.browserProfilesDir, config.browser)
    }
    return this.browser
  }

  status() {
    const config = loadAppConfig(this.configPath)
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
      bilibili: { ownerConfigured: Boolean(channels.bilibiliUid.trim()), login: this.logins.get('bilibili') ?? 'unverified', qrVersion: this.scans.get('bilibili')?.version },
      douyin: {
        ownerConfigured: Boolean(channels.douyinUid.trim() || channels.douyinName.trim()),
        login: this.logins.get('douyin') ?? 'unverified', qrVersion: this.scans.get('douyin')?.version,
      },
      wechat: { ...this.weixin.status(), enterpriseConfigured: wecom.enabled && Boolean(wecom.corpId && wecom.agentId) },
    }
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

  startLogin(platform: BrowserAccountPlatform): boolean {
    if (this.logins.get(platform) === 'opening' || this.scans.has(platform) || this.checks.has(platform)) return false
    this.logins.set(platform, 'opening')
    void (async () => {
      try {
        await this.getBrowser().openForLogin(platform, PLATFORM_HOME_URLS[platform])
        this.logins.set(platform, 'closed')
      } catch {
        this.logins.set(platform, 'unavailable')
      }
    })()
    return true
  }

  startRemoteLogin(platform: BrowserAccountPlatform): boolean {
    if (this.logins.get(platform) === 'opening' || this.scans.has(platform) || this.checks.has(platform)) return false
    const scan: { abort: AbortController; image?: Buffer; version: number } = { abort: new AbortController(), version: 0 }
    this.scans.set(platform, scan)
    this.logins.set(platform, 'opening')
    void (async () => {
      try {
        const result = await this.getBrowser().withPage(platform, (page) =>
          scanBrowserLogin(platform, page, (image) => {
            scan.image = image
            scan.version = ++this.nextQrVersion
            this.logins.set(platform, 'scan')
          }, scan.abort.signal), platform === 'bilibili')
        this.logins.set(platform, scan.abort.signal.aborted ? 'closed' : result)
      } catch {
        this.logins.set(platform, scan.abort.signal.aborted ? 'closed' : 'unavailable')
      } finally {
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

  async verify(platform: BrowserAccountPlatform): Promise<LoginStatus> {
    if (this.scans.has(platform)) return this.logins.get(platform) ?? 'opening'
    if (this.logins.get(platform) === 'opening' || this.checks.has(platform)) return 'opening'
    const cfg = loadAppConfig(this.configPath)
    if (platform === 'bilibili' && cfg.platforms.bilibili.sessdata && cfg.platforms.bilibili.biliJct) {
      this.logins.set(platform, 'saved')
      return 'saved'
    }
    this.checks.add(platform)
    try {
      const cookies = await this.getBrowser().getCookies(platform, [PLATFORM_HOME_URLS[platform]])
      const result = hasLoginCookies(platform, cookies) ? 'saved' : 'missing'
      this.logins.set(platform, result)
      return result
    } catch {
      this.logins.set(platform, 'unavailable')
      return 'unavailable'
    } finally {
      this.checks.delete(platform)
    }
  }

  async close(): Promise<void> {
    this.weixin.cancel()
    for (const platform of this.scans.keys()) this.cancelRemoteLogin(platform)
    await this.browser?.closeAll()
  }
}
