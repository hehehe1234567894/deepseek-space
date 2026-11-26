import fs from 'node:fs'
import path from 'node:path'
import yaml from 'yaml'
import type { AppConfig, PersonaConfig, PlatformId } from './types.js'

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

export function loadAppConfig(explicitPath?: string, cwd: string = process.cwd()): AppConfig {
  const resolvedPath = resolveConfigFile(explicitPath, cwd)
  const baseDir = path.dirname(resolvedPath)
  loadDotEnv(path.join(baseDir, '.env'))

  const parsed = yaml.parse(fs.readFileSync(resolvedPath, 'utf8')) ?? {}
  const data = interpolateEnv(parsed) as Record<string, Record<string, unknown> | undefined>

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
  const rhythm = data.rhythm ?? {}
  const proactive = data.proactive ?? {}
  const system1 = data.system1 ?? {}
  const outbox = data.outbox ?? {}
  const dailyLimits = (outbox.dailyLimits as Record<string, unknown> | undefined) ?? {}
  const features = data.features ?? {}

  const quietRaw = Array.isArray(proactive.quietHours) ? proactive.quietHours : [0, 7]
  const quietStart = asNum(quietRaw[0], 0)
  const quietEnd = asNum(quietRaw[1], 7)

  const minGap = Math.min(4, Math.max(0, asNum(rhythm.interMessageMinSeconds, 0.7)))
  const maxGap = Math.min(4, Math.max(minGap, asNum(rhythm.interMessageMaxSeconds, 2.5)))
  const stickers: Record<string, string> = Object.create(null)
  for (const [id, source] of Object.entries(data.stickers ?? {})) {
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
  }

  return {
    baseDir,
    dsh: {
      provider: asString(dsh.provider, 'deepseek-official'),
      model: asString(dsh.model, 'deepseek-v4-flash'),
      dshHome: resolveRelativePath(baseDir, asString(dsh.dshHome, './.dsh-home')),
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
      executablePath: asString(browser.executablePath, '/usr/bin/google-chrome'),
      headless: asBool(browser.headless, true),
      slowMoMs: Math.max(0, asNum(browser.slowMoMs, 120)),
    },
    owner: {
      name: asString(owner.name, '主人'),
      channels: {
        qq: asRawString(ownerChannels.qq),
        bilibiliUid: asRawString(ownerChannels.bilibiliUid),
        douyinName: asRawString(ownerChannels.douyinName),
        douyinUid: asRawString(ownerChannels.douyinUid),
      },
    },
    platforms: {
      qq: {
        enabled: asBool(qq.enabled, true),
        mode: qq.mode === 'official_v2' ? 'official_v2' : 'onebot_v11',
        onebotWsUrl: qq.onebotWsUrl === '' ? '' : asString(qq.onebotWsUrl, 'ws://127.0.0.1:3001'),
        onebotHttpUrl: qq.onebotHttpUrl === '' ? '' : asString(qq.onebotHttpUrl, 'http://127.0.0.1:3000'),
        onebotAccessToken: asRawString(qq.onebotAccessToken),
        officialAppId: asRawString(qq.officialAppId),
        officialClientSecret: asRawString(qq.officialClientSecret),
        officialApiBase: asString(qq.officialApiBase, 'https://api.sgroup.qq.com'),
        enableQzoneBrowser: asBool(qq.enableQzoneBrowser, true),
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
      },
      douyin: {
        enabled: asBool(douyin.enabled, true),
        defaultInterests: asStringArray(douyin.defaultInterests, [
          '美食探店',
          '搞笑日常',
          '小猫小狗',
        ]),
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
      firstReplyMaxMs: Math.min(5_000, Math.max(0, asNum(rhythm.firstReplyMaxMs, 2600))),
      decisionTimeoutMs: Math.min(800, Math.max(50, asNum(rhythm.decisionTimeoutMs, 400))),
    },
    stickers,
    proactive: {
      enabled: asBool(proactive.enabled, true),
      timezoneOffset: asNum(proactive.timezoneOffset, 8),
      quietHours: [quietStart, quietEnd],
      minContactIntervalMinutes: Math.max(5, asNum(proactive.minContactIntervalMinutes, 120)),
      roamIntervalMinutes: Math.max(5, asNum(proactive.roamIntervalMinutes, 45)),
      heartbeatTickMinutes: Math.max(1, asNum(proactive.heartbeatTickMinutes, 10)),
    },
    system1: {
      provider:
        system1.provider === 'jev' || system1.provider === 'heuristic' || system1.provider === 'laya'
          ? system1.provider
          : 'laya',
      baseUrl: asString(system1.baseUrl, 'http://127.0.0.1:8000'),
      endpointPath: asString(system1.endpointPath, '/v1/systemone'),
      apiKey: asRawString(system1.apiKey),
      timeoutMs: Math.max(200, asNum(system1.timeoutMs, 3000)),
      fallbackToHeuristic: asBool(system1.fallbackToHeuristic, true),
    },
    outbox: {
      observeMode: asBool(outbox.observeMode, false),
      dailyLimits: {
        maxPublicCommentsPerDay: Math.max(0, asNum(dailyLimits.maxPublicCommentsPerDay, 2)),
        maxPublicPostsPerDay: Math.max(0, asNum(dailyLimits.maxPublicPostsPerDay, 2)),
        maxLikesPerDay: Math.max(0, asNum(dailyLimits.maxLikesPerDay, 15)),
      },
    },
    features: {
      proactiveContact: asBool(features.proactiveContact, true),
      autonomousRoam: asBool(features.autonomousRoam, true),
      ambientLifeEvents: asBool(features.ambientLifeEvents, true),
      publicPosting: asBool(features.publicPosting, true),
      publicCommenting: asBool(features.publicCommenting, false),
    },
  }
}

export function loadPersonaConfig(personaPath: string): PersonaConfig {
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
      name: asString(identity.name, '林夏'),
      age: asString(identity.age, '24'),
      gender: asString(identity.gender, '女'),
      role: asString(identity.role, '住在同一座城市的朋友兼搭子'),
      city: asString(identity.city, '杭州'),
      occupation: asString(identity.occupation, '自由插画师'),
      style: asStringArray(identity.style, ['说话自然口语化', '有真实的情绪起伏']),
    },
    coreTraits: asStringArray(raw.coreTraits, ['好奇心强', '夜猫子']),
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
    },
  }
}
