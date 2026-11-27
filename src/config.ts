import fs from 'node:fs'
import path from 'node:path'
import yaml from 'yaml'
import { readAccountSettings, readCompanionPreferences, readReplyPreferences } from './accounts/account-settings.js'
import type { AppConfig, PersonaConfig, PersonaOverrides, PlatformId } from './types.js'

const ENV_PATTERN = /\$\{([A-Z0-9_]+)\}/g

export function loadDotEnv(envPath: string): void {
  if (!fs.existsSync(envPath)) return
  const raw = fs.readFileSync(envPath, 'utf8')
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eqIndex = trimmed.indexOf('=')
    if (eqIndex <= 0) continue
    const key = trimmed.slice(0, eqIndex).trim()
    let val = trimmed.slice(eqIndex + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    if (process.env[key] === undefined) {
      process.env[key] = val
    }
  }
}

export function interpolateEnv(input: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  if (typeof input === 'string') {
    return input.replace(ENV_PATTERN, (_match, key: string) => env[key] ?? '')
  }
  if (Array.isArray(input)) {
    return input.map((item) => interpolateEnv(item, env))
  }
  if (input !== null && typeof input === 'object') {
    const result: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(input)) {
      result[k] = interpolateEnv(v, env)
    }
    return result
  }
  return input
}

export function resolveConfigFile(explicitPath?: string, cwd: string = process.cwd()): string {
  const candidates = [
    explicitPath,
    process.env.DSH_SPACE_CONFIG,
    path.join(cwd, 'config.yaml'),
    path.join(cwd, 'config.example.yaml'),
  ].filter((p): p is string => Boolean(p))

  for (const candidate of candidates) {
    const resolved = path.isAbsolute(candidate) ? candidate : path.resolve(cwd, candidate)
    if (fs.existsSync(resolved)) return resolved
  }

  throw new Error(`No configuration file found. Checked: ${candidates.join(', ')}`)
}

export function resolveHarnessWorkspace(appRoot: string): string {
  return path.resolve(appRoot, process.env.DSH_SPACE_WORKSPACE || '.')
}

export function resolvePersonaFile(configuredPath: string, baseDir: string): string {
  const resolved = path.isAbsolute(configuredPath)
    ? configuredPath
    : path.resolve(baseDir, configuredPath)
  if (fs.existsSync(resolved)) return resolved

  const localPersona = path.join(baseDir, 'persona.yaml')
  if (fs.existsSync(localPersona)) return localPersona

  const examplePersona = path.join(baseDir, 'persona.example.yaml')
  if (fs.existsSync(examplePersona)) return examplePersona

  throw new Error(`Persona file not found: ${resolved}`)
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

function asRawString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function defaultBrowserExecutable(): string {
  if (process.platform !== 'win32') return '/usr/bin/google-chrome'
  const directories = [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
  const browsers = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
  for (const browser of browsers) {
    for (const directory of directories) {
      if (!directory) continue
      const executable = path.join(directory, browser)
      if (fs.existsSync(executable)) return executable
    }
  }
  return 'chrome.exe'
}

function asNum(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function asStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function resolveRelativePath(baseDir: string, target: string): string {
  return path.isAbsolute(target) ? target : path.resolve(baseDir, target)
}

function selectedHarnessCli(baseDir: string): string | undefined {
  const file = path.join(baseDir, '.harness-runtime.json')
  if (!fs.existsSync(file)) return
  const selection = JSON.parse(fs.readFileSync(file, 'utf8')) as { mode?: unknown; cliPath?: unknown } | null
  if (selection?.mode === 'separate') return
  if (selection?.mode === 'existing' && typeof selection.cliPath === 'string' && path.isAbsolute(selection.cliPath) &&
      fs.statSync(selection.cliPath, { throwIfNoEntry: false })?.isFile()) return selection.cliPath
  throw new Error('找不到之前选择的 Harness。在 Windows 中运行 deepseek-space.cmd setup 重新选择。')
}

export function loadAppConfig(explicitPath?: string, cwd: string = process.cwd()): AppConfig {
  const resolvedPath = resolveConfigFile(explicitPath, cwd)
  const baseDir = path.dirname(resolvedPath)
  loadDotEnv(path.join(baseDir, '.env'))

  const parsed = yaml.parse(fs.readFileSync(resolvedPath, 'utf8')) ?? {}
  const data = interpolateEnv(parsed) as Record<string, Record<string, unknown> | undefined>
  const panel = readCompanionPreferences(resolvedPath)
  const deepSeekApiKey = panel.modelKey || process.env.DEEPSEEK_API_KEY || ''

  const dsh = data.dsh ?? {}
  const persona = data.persona ?? {}
  const storage = data.storage ?? {}
  const browser = data.browser ?? {}
  const owner = data.owner ?? {}
  const ownerChannels = (owner.channels as Record<string, unknown> | undefined) ?? {}
  const platforms = data.platforms ?? {}
  const qq = (platforms.qq as Record<string, unknown> | undefined) ?? {}
  const bilibili = (platforms.bilibili as Record<string, unknown> | undefined) ?? {}
  const douyin = (platforms.douyin as Record<string, unknown> | undefined) ?? {}
  const wecom = (platforms.wecom as Record<string, unknown> | undefined) ?? {}
  const qqAccount = readAccountSettings(resolvedPath, 'qq')
  const qqMode = qqAccount.mode ?? (qq.mode === 'official_v2' ? 'official_v2' : 'onebot_v11')
  const officialQqAppId = qqAccount.officialAppId ?? asRawString(qq.officialAppId)
  const legacyQqOwner = qqMode === (qq.mode === 'official_v2' ? 'official_v2' : 'onebot_v11')
    ? asRawString(ownerChannels.qq) : ''
  const officialQqOwner = qqAccount.officialOwnerAppId === officialQqAppId
    ? qqAccount.officialOwnerId ?? '' : !qqAccount.officialAppId ? legacyQqOwner : ''
  const bilibiliAccount = readAccountSettings(resolvedPath, 'bilibili')
  const douyinAccount = readAccountSettings(resolvedPath, 'douyin')
  const rhythm: Record<string, unknown> = { ...data.rhythm, ...readReplyPreferences(resolvedPath) }
  const proactive = data.proactive ?? {}
  const system1 = data.system1 ?? {}
  const system1Provider = system1.provider === 'jev' || system1.provider === 'heuristic' ? system1.provider : 'laya'
  const system1BaseUrl = asString(system1.baseUrl, 'http://127.0.0.1:8000')
  const outbox = data.outbox ?? {}
  const dailyLimits = (outbox.dailyLimits as Record<string, unknown> | undefined) ?? {}
  const features = data.features ?? {}
  const vision = data.vision ?? {}
  const speech = { ...data.speech, ...panel.speech }
  const speechProvider = speech.provider === 'custom' || speech.provider === 'openai' ? speech.provider : 'deepseek'
  const worldContext = data.worldContext ?? {}
  const dashboard = data.dashboard ?? {}

  const quietRaw = Array.isArray(proactive.quietHours) ? proactive.quietHours : [0, 7]
  const quietStart = asNum(quietRaw[0], 0)
  const quietEnd = asNum(quietRaw[1], 7)

  const minGap = Math.min(4, Math.max(0, asNum(rhythm.interMessageMinSeconds, 0.7)))
  const maxGap = Math.min(4, Math.max(minGap, asNum(rhythm.interMessageMaxSeconds, 2.5)))
  const stickers: Record<string, string> = Object.create(null)
  const stickerLabels: Record<string, string> = Object.create(null)
  for (const [id, entry] of Object.entries(data.stickers ?? {})) {
    const definition = entry && typeof entry === 'object' ? entry as Record<string, unknown> : undefined
    const source = definition?.source ?? entry
    if (!/^[a-z0-9_-]{1,32}$/.test(id) || typeof source !== 'string' || !source.trim()) continue
    const asset = source.trim()
    if (/^https:\/\//i.test(asset)) {
      try {
        const url = new URL(asset)
        if (!url.username && !url.password) stickers[id] = url.href
      } catch {
        continue
      }
    } else if (!asset.includes('://')) {
      stickers[id] = resolveRelativePath(baseDir, asset)
    }
    if (Object.hasOwn(stickers, id) && typeof definition?.label === 'string') {
      const label = definition.label.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 80)
      if (label) stickerLabels[id] = label
    }
    const panelLabel = panel.stickerLabels?.[id]
    if (Object.hasOwn(stickers, id) && typeof panelLabel === 'string' && panelLabel) stickerLabels[id] = panelLabel
  }

  return {
    baseDir,
    dsh: {
      deepSeekApiKey,
      provider: asString(dsh.provider, 'deepseek-official'),
      model: asString(dsh.model, 'deepseek-flash'),
      dshHome: resolveRelativePath(baseDir, asString(dsh.dshHome, './.dsh-home')),
      cliPath: selectedHarnessCli(baseDir),
      permissionMode:
        dsh.permissionMode === 'read-only' ||
        dsh.permissionMode === 'workspace-write' ||
        dsh.permissionMode === 'danger-full-access'
          ? dsh.permissionMode
          : 'danger-full-access',
      onlyBoundSessions: asBool(dsh.onlyBoundSessions, false),
      boundSessionIds: asStringArray(dsh.boundSessionIds, []),
    },
    persona: {
      ...(panel.persona ? { overrides: panel.persona } : {}),
      file: resolvePersonaFile(asString(persona.file, './persona.example.yaml'), baseDir),
    },
    storage: {
      sqlitePath: resolveRelativePath(
        baseDir,
        asString(storage.sqlitePath, './data/living-companion.sqlite'),
      ),
      browserProfilesDir: resolveRelativePath(
        baseDir,
        asString(storage.browserProfilesDir, './data/browser-profiles'),
      ),
    },
    browser: {
      executablePath: asString(browser.executablePath, defaultBrowserExecutable()),
      headless: asBool(browser.headless, true),
      slowMoMs: Math.max(0, asNum(browser.slowMoMs, 120)),
    },
    owner: {
      name: asString(owner.name, '主人'),
      channels: {
        qq: qqMode === 'official_v2' ? officialQqOwner : qqAccount.ownerId ?? legacyQqOwner,
        bilibiliUid: bilibiliAccount.ownerUid ?? asRawString(ownerChannels.bilibiliUid),
        douyinName: douyinAccount.ownerName ?? asRawString(ownerChannels.douyinName),
        douyinUid: douyinAccount.ownerUid ?? asRawString(ownerChannels.douyinUid),
        wecomUserId: asRawString(ownerChannels.wecomUserId),
      },
    },
    platforms: {
      qq: {
        enabled: asBool(qq.enabled, true),
        mode: qqMode === 'official_v2' ? 'official_v2' : 'onebot_v11',
        onebotWsUrl: qqAccount.onebotWsUrl ?? (qq.onebotWsUrl === '' ? '' : asString(qq.onebotWsUrl, 'ws://127.0.0.1:3001')),
        onebotHttpUrl: qqAccount.onebotHttpUrl ?? (qq.onebotHttpUrl === '' ? '' : asString(qq.onebotHttpUrl, 'http://127.0.0.1:3000')),
        onebotAccessToken: qqAccount.onebotAccessToken ?? asRawString(qq.onebotAccessToken),
        onebotReverseWsHost: asString(qq.onebotReverseWsHost, '127.0.0.1'),
        onebotReverseWsPort: qqAccount.onebotReverseWsPort !== undefined ? Number(qqAccount.onebotReverseWsPort) : Math.max(0, asNum(qq.onebotReverseWsPort, 0)),
        onebotReverseWsPath: asString(qq.onebotReverseWsPath, '/onebot/v11/ws'),
        officialAppId: officialQqAppId,
        officialClientSecret: qqAccount.officialClientSecret ?? asRawString(qq.officialClientSecret),
        officialApiBase: asString(qq.officialApiBase, 'https://api.sgroup.qq.com'),
        officialWebhookHost: asString(qq.officialWebhookHost, '127.0.0.1'),
        officialWebhookPort: qqAccount.officialWebhookPort !== undefined ? Number(qqAccount.officialWebhookPort) : Math.max(0, asNum(qq.officialWebhookPort, 0)),
        officialWebhookPath: asString(qq.officialWebhookPath, '/qq/webhook'),
        enableQzoneBrowser: panel.qzone ?? asBool(qq.enableQzoneBrowser, true),
      },
      bilibili: {
        enabled: asBool(bilibili.enabled, true),
        sessdata: asRawString(bilibili.sessdata),
        biliJct: asRawString(bilibili.biliJct),
        dedeUserId: asRawString(bilibili.dedeUserId),
        defaultInterests: asStringArray(bilibili.defaultInterests, [
          '独立游戏',
          '数码测评',
          '日常Vlog',
        ]),
        pollInboundSeconds: Math.max(0, asNum(bilibili.pollInboundSeconds, 60)),
      },
      douyin: {
        enabled: asBool(douyin.enabled, true),
        defaultInterests: asStringArray(douyin.defaultInterests, [
          '美食探店',
          '搞笑日常',
          '小猫小狗',
        ]),
        pollInboundMinutes: Math.max(0, asNum(douyin.pollInboundMinutes, 0)),
      },
      wecom: {
        enabled: asBool(wecom.enabled, false),
        corpId: asRawString(wecom.corpId),
        agentId: asRawString(wecom.agentId),
        corpSecret: asRawString(wecom.corpSecret),
        token: asRawString(wecom.token),
        encodingAesKey: asRawString(wecom.encodingAesKey),
        webhookHost: asString(wecom.webhookHost, '127.0.0.1'),
        webhookPort: Math.max(0, asNum(wecom.webhookPort, 0)),
        webhookPath: asString(wecom.webhookPath, '/wecom/callback'),
        apiBase: asString(wecom.apiBase, 'https://qyapi.weixin.qq.com'),
      },
    },
    rhythm: {
      mode:
        rhythm.mode === 'instant' || rhythm.mode === 'slow' || rhythm.mode === 'natural'
          ? rhythm.mode
          : 'natural',
      allowMultiMessage: asBool(rhythm.allowMultiMessage, true),
      typingEnabled: asBool(rhythm.typingEnabled, true),
      interMessageMinSeconds: minGap,
      interMessageMaxSeconds: maxGap,
      inboundDebounceMs: Math.max(0, asNum(rhythm.inboundDebounceMs, 650)),
      firstReplyMaxMs: Math.min(5_000, Math.max(0, asNum(rhythm.firstReplyMaxMs, 2600))),
      decisionTimeoutMs: Math.min(800, Math.max(50, asNum(rhythm.decisionTimeoutMs, 400))),
    },
    stickers,
    stickerLabels,
    proactive: {
      enabled: asBool(proactive.enabled, true),
      timezoneOffset: asNum(proactive.timezoneOffset, 8),
      quietHours: [quietStart, quietEnd],
      minContactIntervalMinutes: Math.max(5, asNum(proactive.minContactIntervalMinutes, 120)),
      roamIntervalMinutes: Math.max(5, asNum(proactive.roamIntervalMinutes, 45)),
      heartbeatTickMinutes: Math.max(1, asNum(proactive.heartbeatTickMinutes, 10)),
    },
    system1: {
      provider: panel.laya?.enabled ? 'laya'
        : panel.laya?.enabled === false && system1Provider === 'laya' ? 'heuristic' : system1Provider,
      baseUrl: panel.laya?.baseUrl ?? system1BaseUrl,
      endpointPath: panel.laya?.endpointPath ?? asString(system1.endpointPath, '/v1/systemone'),
      apiKey: panel.laya?.baseUrl && panel.laya.baseUrl !== system1BaseUrl.replace(/\/+$/, '') ? '' : asRawString(system1.apiKey),
      timeoutMs: panel.laya?.timeoutMs ?? Math.max(200, asNum(system1.timeoutMs, 3000)),
      fallbackToHeuristic: asBool(system1.fallbackToHeuristic, true),
    },
    outbox: {
      observeMode: asBool(outbox.observeMode, false),
      dailyLimits: {
        maxPublicCommentsPerDay: Math.max(0, asNum(dailyLimits.maxPublicCommentsPerDay, 2)),
        maxPublicPostsPerDay: Math.max(0, asNum(dailyLimits.maxPublicPostsPerDay, 2)),
        maxLikesPerDay: Math.max(0, asNum(dailyLimits.maxLikesPerDay, 15)),
        maxDailyAutonomousWakes: Math.max(0, asNum(dailyLimits.maxDailyAutonomousWakes, 24)),
      },
    },
    features: {
      proactiveContact: asBool(features.proactiveContact, true),
      autonomousRoam: asBool(features.autonomousRoam, true),
      ambientLifeEvents: asBool(features.ambientLifeEvents, true),
      publicPosting: asBool(features.publicPosting, true),
      publicCommenting: asBool(features.publicCommenting, false),
      memoryConsolidation: asBool(features.memoryConsolidation, true),
    },
    vision: {
      enabled: asBool(vision.enabled, false),
      baseUrl: asRawString(vision.baseUrl),
      apiKey: asRawString(vision.apiKey),
      model: asRawString(vision.model),
      timeoutMs: Math.max(1000, asNum(vision.timeoutMs, 12_000)),
      maxImagesPerTurn: Math.max(1, asNum(vision.maxImagesPerTurn, 3)),
    },
    speech: {
      provider: speechProvider,
      enabled: asBool(speech.enabled, false),
      replyWithVoice: asBool(speech.replyWithVoice, false),
      baseUrl: speechProvider === 'deepseek' ? 'https://api.deepseek.com/v1'
        : speechProvider === 'openai' ? 'https://api.openai.com/v1' : asRawString(speech.baseUrl),
      apiKey: asRawString(speech.apiKey) || (speechProvider === 'deepseek' ? deepSeekApiKey
        : speechProvider === 'openai' ? process.env.OPENAI_API_KEY ?? '' : ''),
      transcriptionModel: asString(speech.transcriptionModel, 'gpt-transcribe'),
      synthesisModel: asString(speech.synthesisModel, 'gpt-4o-mini-tts'),
      voice: speechProvider === 'deepseek' ? speech.voice === 'tide' ? 'tide' : 'stella' : asString(speech.voice, 'alloy'),
    },
    worldContext: {
      enabled: asBool(worldContext.enabled, false),
      city: asRawString(worldContext.city),
      ...(typeof worldContext.latitude === 'number' && Number.isFinite(worldContext.latitude)
        ? { latitude: worldContext.latitude }
        : {}),
      ...(typeof worldContext.longitude === 'number' && Number.isFinite(worldContext.longitude)
        ? { longitude: worldContext.longitude }
        : {}),
      weatherCacheMinutes: Math.max(5, asNum(worldContext.weatherCacheMinutes, 60)),
      timeoutMs: Math.max(1000, asNum(worldContext.timeoutMs, 5000)),
    },
    dashboard: {
      enabled: asBool(dashboard.enabled, false),
      host: asString(dashboard.host, '127.0.0.1'),
      port: Math.max(0, asNum(dashboard.port, 3789)),
      authToken: asRawString(dashboard.authToken),
    },
  }
}

export function loadPersonaConfig(personaPath: string, overrides?: PersonaOverrides): PersonaConfig {
  const raw = yaml.parse(fs.readFileSync(personaPath, 'utf8')) as Record<string, unknown>
  const identity = (raw.identity as Record<string, unknown> | undefined) ?? {}
  const etiquetteRaw =
    (raw.platformEtiquette as Record<string, Record<string, unknown> | undefined> | undefined) ?? {}

  const readEtiquette = (platform: PlatformId, defaults: { role: string; tone: string; suitableFor: string }) => {
    const item = etiquetteRaw[platform] ?? {}
    return {
      role: asString(item.role, defaults.role),
      tone: asString(item.tone, defaults.tone),
      suitableFor: asString(item.suitableFor, defaults.suitableFor),
    }
  }

  return {
    identity: {
      name: overrides?.name ?? asString(identity.name, '林夏'),
      age: asString(identity.age, '24'),
      gender: asString(identity.gender, '女'),
      role: overrides?.role ?? asString(identity.role, '住在同一座城市的朋友兼搭子'),
      city: asString(identity.city, '杭州'),
      occupation: asString(identity.occupation, '自由插画师'),
      style: overrides?.style ?? asStringArray(identity.style, ['说话自然口语化', '有真实的情绪起伏']),
    },
    coreTraits: overrides?.coreTraits ?? asStringArray(raw.coreTraits, ['好奇心强', '夜猫子']),
    dailySchedule: Array.isArray(raw.dailySchedule)
      ? raw.dailySchedule.map((slot: Record<string, unknown>) => ({
          startHour: asNum(slot.startHour, 0),
          endHour: asNum(slot.endHour, 24),
          phase: asString(slot.phase, '日常'),
          activity: asString(slot.activity, '做自己的事'),
          moodHint: asString(slot.moodHint, '平静'),
        }))
      : [],
    backstory: Array.isArray(raw.backstory)
      ? raw.backstory.map((item: Record<string, unknown>, idx: number) => ({
          id: asString(item.id, `backstory-${idx}`),
          text: asString(item.text, ''),
          visibility: item.visibility === 'hidden' ? 'hidden' : 'public',
          revealStage: asNum(item.revealStage, 1),
        }))
      : [],
    secrets: Array.isArray(raw.secrets)
      ? raw.secrets.map((item: Record<string, unknown>, idx: number) => ({
          id: asString(item.id, `secret-${idx}`),
          text: asString(item.text, ''),
          revealCondition: asString(item.revealCondition, '关系深入时'),
        }))
      : [],
    platformEtiquette: {
      qq: readEtiquette('qq', {
        role: '日常私聊 + QQ空间碎碎念',
        tone: '短句、口语化、分条发送',
        suitableFor: '日常闲聊、问候、随时丢好玩链接、发QQ空间动态',
      }),
      bilibili: readEtiquette('bilibili', {
        role: '深度兴趣交流 + 公开动态',
        tone: '轻松聊视频、UP主与生活感悟',
        suitableFor: '私信推荐长视频、发表B站公开动态',
      }),
      douyin: readEtiquette('douyin', {
        role: '碎片娱乐与探店分享',
        tone: '简短直接、带点吐槽',
        suitableFor: '私信分享搞笑短视频、美食探店、萌宠视频',
      }),
      wecom: readEtiquette('wecom', {
        role: '微信直达提醒（通过企业微信微信插件）',
        tone: '温暖简洁、适合日常快速打招呼与重要提醒',
        suitableFor: '重要日程约定提醒、在微信里直接聊天',
      }),
    },
  }
}
