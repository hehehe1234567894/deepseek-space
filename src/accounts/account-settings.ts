import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { PersonaOverrides, QQPlatformConfig, RhythmConfig, SpeechConfig } from '../types.js'
import { localOneBotAddress } from './onebot-status.js'

export type AccountPlatform = 'qq' | 'bilibili' | 'douyin'
type AccountField = { key: string; label: string; secret?: boolean; options?: Array<{ value: string; label: string }> }
export const ACCOUNT_FIELDS: Record<AccountPlatform, AccountField[]> = {
  qq: [
    { key: 'mode', label: 'QQ 接入方式', options: [
      { value: 'onebot_v11', label: 'OneBot v11（NapCat、Lagrange、LLOneBot）' },
      { value: 'official_v2', label: 'QQ 官方机器人' },
    ] },
    { key: 'ownerId', label: 'OneBot 主人 QQ 号' },
    { key: 'onebotWsUrl', label: 'OneBot 本机正向 WebSocket 地址（可选）' },
    { key: 'onebotHttpUrl', label: 'OneBot 本机 HTTP 地址（可选）' },
    { key: 'onebotReverseWsPort', label: 'OneBot 反向 WebSocket 端口（0 为关闭）' },
    { key: 'onebotAccessToken', label: 'OneBot 访问令牌（可选）', secret: true },
    { key: 'officialAppId', label: '官方机器人 AppID（可选）' },
    { key: 'officialClientSecret', label: '官方机器人 AppSecret（可选）', secret: true },
    { key: 'officialWebhookPort', label: '官方机器人本机回调端口（0 为关闭）' },
  ],
  bilibili: [{ key: 'ownerUid', label: '主人 B 站 UID' }],
  douyin: [
    { key: 'ownerName', label: '私信列表中显示的主人昵称' },
    { key: 'ownerUid', label: '主人抖音号（可选）' },
  ],
}

export const ACCOUNT_PLATFORMS = Object.keys(ACCOUNT_FIELDS) as AccountPlatform[]
export const PANEL_CONTACT_FIELDS: Record<AccountPlatform, string[]> = {
  qq: ['onebotWsUrl'],
  bilibili: ['ownerUid'],
  douyin: ['ownerName', 'ownerUid'],
}

export function isAccountPlatform(value: unknown): value is AccountPlatform {
  return typeof value === 'string' && Object.hasOwn(ACCOUNT_FIELDS, value)
}

function accountDirectory(configPath: string): string {
  return path.join(path.dirname(configPath), '.accounts', path.basename(configPath))
}

function accountFile(configPath: string, platform: AccountPlatform): string {
  return path.join(accountDirectory(configPath), platform + '.json')
}

export function loadAccountPanelToken(configPath: string, override?: string): { token: string; file?: string } {
  const validate = (token: string) => {
    if (!/^[!-~]{24,512}$/.test(token)) throw new Error('账号面板令牌须为至少 24 个无空格的 ASCII 字符。')
    return token
  }
  if (override !== undefined) return { token: validate(override) }
  const dir = accountDirectory(configPath)
  const file = path.join(dir, 'panel-token')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.writeFileSync(file, randomBytes(32).toString('base64url') + '\n', { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  // The Windows launcher protects the state directory with NTFS ACLs.
  if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o077) !== 0) {
    throw new Error('账号面板令牌文件权限过宽，请设为仅自己可读写。')
  }
  return { token: validate(fs.readFileSync(file, 'utf8').trim()), file }
}

export function readAccountSettings(configPath: string, platform: AccountPlatform): Record<string, string> {
  const file = accountFile(configPath, platform)
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error('无法读取本机账号设置文件。')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('本机账号设置文件格式无效。')
  const source = parsed as Record<string, unknown>
  const keys = ACCOUNT_FIELDS[platform].map(({ key }) => key)
  if (platform === 'qq') keys.push('officialOwnerId', 'officialOwnerAppId', 'managedNapCat')
  return Object.fromEntries(keys.flatMap((key) =>
    typeof source[key] === 'string' ? [[key, source[key]]] : [],
  ))
}

export function validateAccountPatch(platform: AccountPlatform, raw: Record<string, unknown>): Record<string, string> {
  const patch: Record<string, string> = {}
  for (const [key, input] of Object.entries(raw)) {
    const field = ACCOUNT_FIELDS[platform].find((item) => item.key === key)
    if (!field || typeof input !== 'string') throw new Error('账号设置中有无效字段。')
    const value = input.trim()
    if (!value) continue
    if (value.length > 512 || /[\p{Cc}]/u.test(value)) throw new Error(field.label + ' 的格式无效。')
    if (key === 'ownerUid' && platform === 'bilibili' && !/^\d+$/.test(value)) {
      throw new Error('B 站 UID 应为数字。')
    }
    if (field.options && !field.options.some((option) => option.value === value)) throw new Error('请选择支持的接入方式。')
    if (key === 'ownerId' && !/^\d{3,20}$/.test(value)) throw new Error('OneBot 主人 QQ 号应为数字。')
    if (key.endsWith('Port') && (!/^\d{1,5}$/.test(value) || Number(value) > 65535)) throw new Error('端口须在 0 至 65535 之间。')
    if (key === 'onebotHttpUrl' || key === 'onebotWsUrl') {
      let url: URL
      try {
        url = new URL(value)
      } catch {
        throw new Error('OneBot 地址格式无效。')
      }
      const protocols = key === 'onebotHttpUrl' ? ['http:', 'https:'] : ['ws:', 'wss:']
      if (!protocols.includes(url.protocol) ||
          !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
          url.username || url.password || url.search || url.hash) {
        throw new Error('请使用不含凭据的本机 OneBot 地址。')
      }
    }
    patch[key] = value
  }
  return patch
}

export function saveAccountSettings(
  configPath: string,
  platform: AccountPlatform,
  fields: Record<string, unknown>,
): boolean {
  const patch = validateAccountPatch(platform, fields)
  if (!Object.keys(patch).length) return false
  updateAccount(configPath, platform, patch)
  return true
}

export function savePanelContacts(
  configPath: string,
  platform: AccountPlatform,
  fields: Record<string, unknown>,
  qq: QQPlatformConfig,
): { tokenCleared: boolean } {
  const keys = Object.keys(fields)
  if (!keys.length || keys.some((key) => !PANEL_CONTACT_FIELDS[platform].includes(key))) {
    throw new Error('面板只接受联系人和本机 OneBot 地址。')
  }
  const patch = validateAccountPatch(platform, fields)
  for (const key of keys) {
    if (key !== 'onebotWsUrl') patch[key] ??= ''
  }
  if (platform !== 'qq') {
    updateAccount(configPath, platform, patch)
    return { tokenCleared: false }
  }

  const file = accountFile(configPath, 'qq')
  return withAccountLock(file, () => {
    const current = readAccountSettings(configPath, 'qq')
    if ((current.mode ?? qq.mode) !== 'onebot_v11') throw new Error('请先选择 OneBot 接入。')
    const address = localOneBotAddress(patch.onebotWsUrl ?? '')
    const previous = localOneBotAddress(current.onebotWsUrl ?? qq.onebotWsUrl)
    const changed = Boolean(address && address.href !== previous?.href)
    if (address) patch.onebotWsUrl = address.href
    if (changed) {
      patch.onebotAccessToken = ''
      patch.managedNapCat = ''
    }
    if (Object.keys(patch).length) writePrivateJson(file, { ...current, ...patch })
    return { tokenCleared: changed && Boolean(current.onebotAccessToken ?? qq.onebotAccessToken) }
  })
}

export function setOneBotBridge(
  configPath: string,
  endpoint: string,
  accessToken = '',
  managedNapCat?: 'docker' | 'bubblewrap',
  ownerId?: string,
): void {
  if (ownerId !== undefined && !/^\d{3,20}$/.test(ownerId)) throw new Error('OneBot 主人 QQ 号应为数字。')
  let url: URL
  try {
    url = new URL(endpoint.trim())
  } catch {
    throw new Error('外部 OneBot 地址格式无效。')
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (endpoint.length > 512 || /[\p{Cc}]/u.test(endpoint) ||
      !['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入不含账号或令牌的 ws:// 或 wss:// 地址。')
  }
  const token = accessToken.trim()
  if (token && (!/^[!-~]{1,512}$/.test(token) || (url.protocol === 'ws:' && !loopback))) {
    throw new Error('带令牌的外部 OneBot 请用 wss://，或在本机通过回环地址接入。')
  }
  updateAccount(configPath, 'qq', {
    mode: 'onebot_v11',
    onebotWsUrl: url.href,
    onebotHttpUrl: '',
    onebotReverseWsPort: '0',
    onebotAccessToken: token,
    managedNapCat: managedNapCat ?? '',
    ...(ownerId === undefined ? {} : { ownerId }),
  })
}

function updateAccount(configPath: string, platform: AccountPlatform, patch: Record<string, string>): void {
  const file = accountFile(configPath, platform)
  withAccountLock(file, () => {
    const record = { ...readAccountSettings(configPath, platform), ...patch }
    writePrivateJson(file, record)
  })
}

function writePrivateJson(file: string, record: object): void {
  const temporary = path.join(path.dirname(file), '.' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(temporary, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

interface CompanionPreferences {
  modelKey?: string
  persona?: PersonaOverrides
  laya?: { enabled: boolean; baseUrl?: string; endpointPath?: string; timeoutMs?: number }
  qzone?: boolean
  speech?: Partial<SpeechConfig>
  stickerLabels?: Record<string, string>
}

export function readCompanionPreferences(configPath: string): CompanionPreferences {
  const file = path.join(accountDirectory(configPath), 'companion.json')
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error()
    return record as CompanionPreferences
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error('无法读取本机伴侣设置。')
  }
}

export function updateCompanionPreferences(
  configPath: string,
  section: keyof CompanionPreferences,
  fields: Record<string, unknown>,
): void {
  const file = path.join(accountDirectory(configPath), 'companion.json')
  withAccountLock(file, () => {
    const current = readCompanionPreferences(configPath)
    const text = (field: string, max: number) => {
      const value = fields[field]
      if (value === undefined) return ''
      if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
        throw new Error('设置内容格式无效或过长。')
      }
      return value.trim()
    }
    const flag = (field: string) => {
      if (typeof fields[field] !== 'boolean') throw new Error('开关设置格式无效。')
      return fields[field]
    }
    const serviceAddress = (value: string, localOnly: boolean): string => {
      let url: URL
      try { url = new URL(value) } catch { throw new Error('服务地址格式无效。') }
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      if (url.username || url.password || url.search || url.hash ||
          (!local && (localOnly || url.protocol !== 'https:')) || !['http:', 'https:'].includes(url.protocol)) {
        throw new Error(localOnly ? '请输入本机 Laya 服务地址。' : '请输入 HTTPS 或本机语音服务地址。')
      }
      return url.href.replace(/\/+$/, '')
    }
    if (section === 'modelKey') {
      const key = text('apiKey', 512)
      if (!/^[!-~]+$/.test(key)) throw new Error('请输入有效的 DeepSeek API Key。')
      current.modelKey = key
    } else if (section === 'persona') {
      const name = text('name', 80)
      const role = text('role', 240)
      if (!name || !role) throw new Error('请填写名字和角色。')
      current.persona = {
        name, role,
        style: text('style', 2000).split('\n').map((line) => line.trim()).filter(Boolean),
        coreTraits: text('coreTraits', 2000).split('\n').map((line) => line.trim()).filter(Boolean),
      }
    } else if (section === 'laya') {
      const baseUrl = text('baseUrl', 512)
      const endpointPath = text('endpointPath', 160)
      const timeoutMs = fields.timeoutMs
      if (endpointPath && !/^\/[a-z0-9_/-]+$/i.test(endpointPath) ||
          typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 200 || timeoutMs > 30_000) {
        throw new Error('请检查 Laya 接口路径和超时设置。')
      }
      current.laya = {
        enabled: flag('enabled'),
        ...(baseUrl ? { baseUrl: serviceAddress(baseUrl, true) } : {}),
        ...(endpointPath ? { endpointPath } : {}),
        timeoutMs,
      }
    } else if (section === 'qzone') {
      current.qzone = flag('enabled')
    } else if (section === 'stickerLabels') {
      const id = text('id', 32)
      if (!/^[a-z0-9_-]{1,32}$/.test(id)) throw new Error('表情包 ID 无效。')
      const label = text('label', 80).replace(/\s+/g, ' ')
      const labels = { ...current.stickerLabels }
      if (label) labels[id] = label
      else delete labels[id]
      current.stickerLabels = labels
    } else {
      const provider = fields.provider
      if (provider !== 'deepseek' && provider !== 'openai' && provider !== 'custom') throw new Error('请选择语音供应商。')
      const baseUrl = provider === 'custom' ? serviceAddress(text('baseUrl', 512), false) : ''
      const apiKey = text('apiKey', 512)
      if (apiKey && !/^[!-~]+$/.test(apiKey)) throw new Error('语音 API Key 格式无效。')
      const sameService = provider === current.speech?.provider && baseUrl === current.speech?.baseUrl
      current.speech = {
        provider, baseUrl, enabled: flag('enabled'), replyWithVoice: flag('replyWithVoice'),
        transcriptionModel: text('transcriptionModel', 100), synthesisModel: text('synthesisModel', 100),
        voice: text('voice', 80),
        apiKey: apiKey || (sameService ? current.speech?.apiKey ?? '' : ''),
      }
    }
    writePrivateJson(file, current)
  })
}

function withAccountLock<T>(file: string, action: () => T): T {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const lock = file + '.lock'
  let fd: number
  try {
    fd = fs.openSync(lock, 'wx', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const existing = fs.statSync(lock, { throwIfNoEntry: false })
    if (existing && Date.now() - existing.mtimeMs < 30_000) throw new Error('设置正在由另一处保存，请稍后重试。')
    if (existing) fs.rmSync(lock, { force: true })
    fd = fs.openSync(lock, 'wx', 0o600)
  }
  try {
    return action()
  } finally {
    fs.closeSync(fd)
    fs.rmSync(lock, { force: true })
  }
}

const hashCode = (text: string) => createHash('sha256').update(text).digest()

function qqPanelGrantFile(configPath: string): string {
  return path.join(accountDirectory(configPath), 'qq-panel-grant.json')
}

export function issueQqPanelGrant(configPath: string, now = Date.now()): string {
  const file = qqPanelGrantFile(configPath)
  const code = randomBytes(16).toString('hex')
  const expiresAt = now + 10 * 60_000
  withAccountLock(file, () => writePrivateJson(file, { expiresAt, digest: hashCode(code).toString('hex') }))
  return code
}

export function withQqPanelGrant<T>(configPath: string, input: unknown, action: () => T): T | undefined {
  if (typeof input !== 'string' || !/^[a-f0-9]{32}$/i.test(input.trim())) return
  const file = qqPanelGrantFile(configPath)
  if (!fs.existsSync(file)) return
  return withAccountLock(file, () => {
    if (!fs.existsSync(file)) return
    const grant = JSON.parse(fs.readFileSync(file, 'utf8')) as { expiresAt?: number; digest?: string } | null
    const digest = grant?.digest
    if (typeof grant?.expiresAt !== 'number' || !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= Date.now() ||
        typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
        !timingSafeEqual(hashCode(input.trim().toLowerCase()), Buffer.from(digest, 'hex'))) return
    const result = action()
    if (result !== null) fs.rmSync(file)
    return result
  })
}

export function issueQqPairing(configPath: string, appId: string, now = Date.now()) {
  const file = path.join(accountDirectory(configPath), 'qq-pairing.json')
  const code = randomBytes(12).toString('hex')
  const expiresAt = now + 5 * 60_000
  withAccountLock(file, () => writePrivateJson(file, { appId, expiresAt, digest: hashCode(code).toString('hex') }))
  return { message: '绑定 ' + code, expiresAt }
}

export function completeQqPairing(configPath: string, appId: string, text: string, openid: string, now = Date.now()): boolean {
  const code = text.trim().match(/^绑定\s+([a-f0-9]{24})$/i)?.[1]
  if (!code || !/^[A-Za-z0-9_-]{3,128}$/.test(openid)) return false
  const file = path.join(accountDirectory(configPath), 'qq-pairing.json')
  if (!fs.existsSync(file)) return false
  return withAccountLock(file, () => {
    if (!fs.existsSync(file)) return false
    const pending = JSON.parse(fs.readFileSync(file, 'utf8')) as { appId: string; expiresAt: number; digest: string }
    if (pending.appId !== appId || pending.expiresAt <= now || !/^[a-f0-9]{64}$/.test(pending.digest) ||
        !timingSafeEqual(hashCode(code.toLowerCase()), Buffer.from(pending.digest, 'hex'))) return false
    updateAccount(configPath, 'qq', { officialOwnerId: openid, officialOwnerAppId: appId })
    fs.rmSync(file, { force: true })
    return true
  })
}

export interface DialoguePreference {
  enabled: boolean
}

export function readDialogueSending(configPath: string): DialoguePreference {
  const file = path.join(accountDirectory(configPath), 'dialogue-access.json')
  try {
    return { enabled: (JSON.parse(fs.readFileSync(file, 'utf8')) as { enabled?: boolean } | null)?.enabled === true }
  } catch {
    return { enabled: false }
  }
}

export function setDialogueSending(configPath: string, enabled: boolean): void {
  const file = path.join(accountDirectory(configPath), 'dialogue-access.json')
  withAccountLock(file, () => writePrivateJson(file, { enabled }))
}

type DialogueRound = { at: number; user: string; assistant: string }

function dialogueHistoryFile(configPath: string, sessionId: string): string {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(sessionId)) throw new Error('会话编号格式无效。')
  return path.join(accountDirectory(configPath), 'remote-dialogues', `${sessionId}.json`)
}

export function readDialogueHistory(configPath: string, sessionId: string): DialogueRound[] {
  try {
    const rounds: unknown = JSON.parse(fs.readFileSync(dialogueHistoryFile(configPath, sessionId), 'utf8'))
    return Array.isArray(rounds) ? rounds : []
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

export function appendDialogueRound(configPath: string, sessionId: string, round: DialogueRound): void {
  const file = dialogueHistoryFile(configPath, sessionId)
  withAccountLock(file, () => writePrivateJson(file, [...readDialogueHistory(configPath, sessionId), round].slice(-60)))
}

export type WeixinAuthorization = { token: string; botId: string; userId: string; baseUrl: string }

export function hasWeixinAuthorization(configPath: string): boolean {
  return fs.existsSync(path.join(accountDirectory(configPath), 'weixin-authorization.json'))
}

export function saveWeixinAuthorization(configPath: string, authorization: WeixinAuthorization): void {
  const file = path.join(accountDirectory(configPath), 'weixin-authorization.json')
  withAccountLock(file, () => {
    if (fs.existsSync(file)) throw new Error('已有微信授权。')
    writePrivateJson(file, authorization)
  })
}

type ReplyPreferences = Pick<RhythmConfig, 'mode' | 'allowMultiMessage' | 'typingEnabled'> & { inboundDebounceMs: number }

function validateReplyPreferences(fields: Record<string, unknown>): Partial<ReplyPreferences> {
  const patch: Partial<ReplyPreferences> = {}
  for (const [key, value] of Object.entries(fields)) {
    switch (key) {
      case 'mode':
        if (value !== 'natural' && value !== 'instant' && value !== 'slow') throw new Error('请选择支持的回复节奏。')
        patch.mode = value
        break
      case 'allowMultiMessage':
      case 'typingEnabled':
        if (typeof value !== 'boolean') throw new Error('回复开关应为开启或关闭。')
        patch[key] = value
        break
      case 'inboundDebounceMs':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 2000) {
          throw new Error('合并等待时间须为 0 至 2000 毫秒的整数。')
        }
        patch.inboundDebounceMs = value
        break
      default:
        throw new Error('该设置须在 Ubuntu 终端修改。')
    }
  }
  return patch
}

function replyPreferencesFile(configPath: string): string {
  return path.join(accountDirectory(configPath), 'reply-preferences.json')
}

export function readReplyPreferences(configPath: string): Partial<ReplyPreferences> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(replyPreferencesFile(configPath), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return validateReplyPreferences(parsed as Record<string, unknown>)
  } catch {
    return {}
  }
}

export function saveReplyPreferences(configPath: string, fields: Record<string, unknown>): void {
  const patch = validateReplyPreferences(fields)
  const file = replyPreferencesFile(configPath)
  withAccountLock(file, () => writePrivateJson(file, { ...readReplyPreferences(configPath), ...patch }))
}
