import { loadAppConfig, loadPersonaConfig } from '../config.js'
import { LivingStore, type NewMemoryInput } from '../storage/living-store.js'
import type { MemoryRecord } from '../types.js'
import { updateCompanionPreferences } from './account-settings.js'

function memoryView({ id, category, content, importance, tags, updatedAt }: MemoryRecord) {
  return { id, category, content, importance, tags, updatedAt }
}

function memoryInput(fields: Record<string, unknown>): NewMemoryInput {
  const { category, content, importance, tags } = fields
  if (typeof category !== 'string' || !category.trim() || category.length > 40 ||
      typeof content !== 'string' || !content.trim() || content.length > 2_000 ||
      typeof importance !== 'number' || !Number.isInteger(importance) || importance < 1 || importance > 10 ||
      typeof tags !== 'string' || tags.length > 250) throw new Error('请填写类别、内容和 1 至 10 之间的重要性。')
  const labels = tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean).slice(0, 10)
  return { category: category.trim(), content: content.trim(), importance, tags: labels }
}

function displayServiceAddress(value: string, localOnly = false): string {
  try {
    const url = new URL(value)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (localOnly && !local) return ''
    if (!url.username && !url.password && !url.hash && !url.search &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && local))) return value
  } catch {
    // The terminal can show the complete local configuration.
  }
  return ''
}

export class CompanionPanel {
  private storage?: { path: string; store: LivingStore }

  constructor(private readonly configPath: string) {}

  private database(sqlitePath = loadAppConfig(this.configPath).storage.sqlitePath): LivingStore {
    if (this.storage?.path !== sqlitePath) {
      this.close()
      this.storage = { path: sqlitePath, store: new LivingStore(sqlitePath) }
    }
    return this.storage.store
  }

  overview() {
    const config = loadAppConfig(this.configPath)
    const store = this.database(config.storage.sqlitePath)
    const persona = loadPersonaConfig(config.persona.file, config.persona.overrides)
    const features = { ...config.features, ...store.getRuntimeOverrides().features }
    const speech = config.speech!
    return {
      model: { keyConfigured: Boolean(config.dsh.deepSeekApiKey) },
      persona: { identity: persona.identity, coreTraits: persona.coreTraits, dailySchedule: persona.dailySchedule },
      stories: {
        backstory: persona.backstory.filter(({ visibility }) => visibility === 'public').map(({ text }) => text),
        timeline: store.listLifeEvents(20).map(({ title, summary, status }) => ({ title, summary, status })),
      },
      behavior: features,
      qqSpace: {
        enabled: config.platforms.qq.enableQzoneBrowser,
        postingEnabled: features.publicPosting,
        observeMode: store.getRuntimeOverrides().observeMode ?? config.outbox.observeMode,
      },
      laya: {
        enabled: config.system1.provider === 'laya', baseUrl: displayServiceAddress(config.system1.baseUrl, true),
        endpointPath: /^\/[a-z0-9_/-]+$/i.test(config.system1.endpointPath) ? config.system1.endpointPath : '',
        timeoutMs: config.system1.timeoutMs,
        keyConfigured: Boolean(config.system1.apiKey),
      },
      speech: {
        provider: speech.provider, enabled: speech.enabled, replyWithVoice: speech.replyWithVoice,
        baseUrl: speech.provider === 'custom' ? displayServiceAddress(speech.baseUrl) : '',
        transcriptionModel: speech.transcriptionModel, synthesisModel: speech.synthesisModel,
        voice: speech.voice, keyConfigured: Boolean(speech.apiKey),
      },
    }
  }

  save(section: 'persona' | 'laya' | 'qzone' | 'speech' | 'features' | 'sticker-labels' | 'model-key', fields: Record<string, unknown>) {
    if (section === 'model-key') {
      updateCompanionPreferences(this.configPath, 'modelKey', fields)
      return
    }
    if (section === 'features') {
      const { ambientLifeEvents, memoryConsolidation } = fields
      if (typeof ambientLifeEvents !== 'boolean' || typeof memoryConsolidation !== 'boolean' ||
          Object.keys(fields).length !== 2) throw new Error('行为设置格式无效。')
      this.database().setRuntimeOverrides({ features: { ambientLifeEvents, memoryConsolidation } })
      return
    }
    if (section === 'sticker-labels') {
      if (typeof fields.id !== 'string' || !Object.hasOwn(loadAppConfig(this.configPath).stickers ?? {}, fields.id)) {
        throw new Error('表情包未登记。')
      }
      updateCompanionPreferences(this.configPath, 'stickerLabels', fields)
      return
    }
    updateCompanionPreferences(this.configPath, section, fields)
  }

  memories(query: string) {
    return this.database().searchMemories(query.trim().slice(0, 200), 50).map(memoryView)
  }

  addMemory(fields: Record<string, unknown>) {
    return memoryView(this.database().addOwnerMemory(memoryInput(fields)))
  }

  editMemory(id: number, fields: Record<string, unknown>) {
    if (!Number.isSafeInteger(id) || id <= 0) return null
    if (typeof fields.updatedAt !== 'string' || fields.updatedAt.length > 40) {
      throw new Error('请刷新后再编辑这条记忆。')
    }
    const updated = this.database().editOwnerMemory(id, memoryInput(fields), fields.updatedAt)
    return updated && memoryView(updated)
  }

  deleteMemory(id: number): boolean {
    return Number.isSafeInteger(id) && id > 0 && this.database().retireMemory(id)
  }

  close(): void {
    this.storage?.store.close()
    this.storage = undefined
  }
}
