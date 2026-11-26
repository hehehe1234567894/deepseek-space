import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { ReplyPace } from '../life/rhythm-engine.js'
import { compileMemoryQuery, MIN_MEMORY_RELEVANCE } from './memory-search.js'
import type {
  ContextOverlay,
  DriveState,
  InboundSocialEvent,
  LifeEventRecord,
  LifeEventStatus,
  MemoryRecord,
  MessageDirection,
  MoodState,
  PlatformId,
  ProactiveState,
  PromiseRecord,
  RelationshipStage,
  RelationshipState,
  RoamHistoryRecord,
  SocialMessageRecord,
} from '../types.js'

export interface NewMemoryInput {
  category: string
  content: string
  importance?: number
  tags?: string[]
  umo?: string
}

export interface ConversationScope {
  umo: string
  continuedUmos?: string[]
  inboundId?: number
  arrivedAt?: number
  pace?: ReplyPace
}

export interface ConversationContinuation {
  sessionId: string
  topic: string
  updatedAt: number
  turns: number
  recalledIds: number[]
}

export interface NewLifeEventInput {
  id?: string
  kind: string
  platform: PlatformId | 'offline'
  title: string
  summary: string
  status?: LifeEventStatus
  reason?: string
  moodImpact?: string
  visibility?: 'private' | 'public'
  sharedWithOwner?: boolean
}

export interface NewRoamEntryInput {
  platform: PlatformId
  itemId: string
  url: string
  title: string
  author: string
  summary: string
  action: RoamHistoryRecord['action']
  sharedWithOwner?: boolean
}

export interface NewSocialMessageInput {
  platform: PlatformId
  umo: string
  direction: MessageDirection
  senderId: string
  content: string
  media?: string[]
}

export interface NewPromiseInput {
  id?: string
  content: string
  dueAt: string
  preferredPlatform?: PlatformId
}

export class LivingStore {
  private readonly db: Database.Database

  constructor(sqlitePath: string) {
    if (sqlitePath !== ':memory:') {
      fs.mkdirSync(path.dirname(sqlitePath), { recursive: true })
    }
    this.db = new Database(sqlitePath)
    this.db.pragma('journal_mode = WAL')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        content TEXT NOT NULL,
        importance INTEGER NOT NULL,
        tags_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS life_events (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        platform TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'done',
        reason TEXT NOT NULL DEFAULT '',
        mood_impact TEXT NOT NULL,
        visibility TEXT NOT NULL,
        shared_with_owner INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS roam_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT NOT NULL,
        item_id TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        summary TEXT NOT NULL,
        action TEXT NOT NULL,
        shared_with_owner INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS social_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT NOT NULL,
        umo TEXT NOT NULL,
        direction TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        content TEXT NOT NULL,
        media_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS inbound_receipts (
        umo TEXT NOT NULL,
        raw_id TEXT NOT NULL,
        PRIMARY KEY (umo, raw_id)
      );

      CREATE TABLE IF NOT EXISTS promises (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        due_at TEXT NOT NULL,
        preferred_platform TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        fulfilled_at TEXT
      );

      CREATE TABLE IF NOT EXISTS kv_state (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memories_importance ON memories(importance DESC, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_roam_platform_created ON roam_history(platform, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_created ON social_messages(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_umo ON social_messages(umo, id DESC);
      CREATE INDEX IF NOT EXISTS idx_promises_status_due ON promises(status, due_at ASC);
    `)

    // Safe column migrations for pre-existing SQLite databases
    for (const stmt of [
      "ALTER TABLE life_events ADD COLUMN status TEXT NOT NULL DEFAULT 'done'",
      "ALTER TABLE life_events ADD COLUMN reason TEXT NOT NULL DEFAULT ''",
      'ALTER TABLE memories ADD COLUMN umo TEXT',
    ]) {
      try {
        this.db.exec(stmt)
      } catch {
        // Column already exists
      }
    }
  }

  close(): void {
    this.db.close()
  }

  // ── Memories ───────────────────────────────────────────────────────────────

  saveMemory(input: NewMemoryInput): MemoryRecord {
    const now = new Date().toISOString()
    const importance = Math.max(1, Math.min(10, Math.round(input.importance ?? 5)))
    const tags = input.tags ?? []

    const existing = this.db
      .prepare('SELECT id, importance, tags_json, created_at FROM memories WHERE category = ? AND content = ? AND umo IS ? LIMIT 1')
      .get(input.category, input.content, input.umo ?? null) as
      | { id: number; importance: number; tags_json: string; created_at: string }
      | undefined

    if (existing) {
      const mergedTags = Array.from(new Set([...(JSON.parse(existing.tags_json) as string[]), ...tags]))
      const nextImportance = Math.max(existing.importance, importance)
      this.db
        .prepare('UPDATE memories SET importance = ?, tags_json = ?, updated_at = ? WHERE id = ?')
        .run(nextImportance, JSON.stringify(mergedTags), now, existing.id)
      return {
        id: existing.id,
        category: input.category,
        content: input.content,
        importance: nextImportance,
        tags: mergedTags,
        createdAt: existing.created_at,
        updatedAt: now,
      }
    }

    const res = this.db
      .prepare(
        'INSERT INTO memories (category, content, importance, tags_json, created_at, updated_at, umo) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(input.category, input.content, importance, JSON.stringify(tags), now, now, input.umo ?? null)

    return {
      id: Number(res.lastInsertRowid),
      category: input.category,
      content: input.content,
      importance,
      tags,
      createdAt: now,
      updatedAt: now,
    }
  }

  listMemories(limit = 20): MemoryRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM memories ORDER BY importance DESC, updated_at DESC LIMIT ?')
      .all(Math.max(1, limit)) as Array<Record<string, unknown>>
    return rows.map(mapMemoryRow)
  }

  searchMemories(query: string, limit = 10, scope?: ConversationScope): MemoryRecord[] {
    const trimmed = query.trim()
    if (!trimmed) return scope ? [] : this.listMemories(limit)
    const bounded = Math.max(1, limit)
    const scopes = scope ? [scope.umo, ...(scope.continuedUmos ?? [])] : []
    const where = scope ? `WHERE umo IS NULL OR umo IN (${scopes.map(() => '?').join(', ')})` : ''
    const candidates = this.db
      .prepare(`SELECT * FROM memories ${where} ORDER BY importance DESC, updated_at DESC${scope ? '' : ' LIMIT 500'}`)
      .iterate(...scopes) as Iterable<Record<string, unknown>>

    const score = compileMemoryQuery(trimmed)
    const scored: Array<{ record: MemoryRecord; rank: number }> = []
    for (const row of candidates) {
      const record = mapMemoryRow(row)
      const aliasScore = Math.max(0, ...record.tags.map(score))
      const relevance = Math.max(score(record.content), aliasScore >= MIN_MEMORY_RELEVANCE ? aliasScore + 5 : 0)
      if (relevance >= MIN_MEMORY_RELEVANCE) scored.push({ record, rank: relevance + record.importance * 0.25 })
    }

    scored.sort((a, b) => b.rank - a.rank)
    return scored.slice(0, bounded).map((entry) => entry.record)
  }

  // ── Life Events ────────────────────────────────────────────────────────────

  addLifeEvent(input: NewLifeEventInput): LifeEventRecord {
    const now = new Date().toISOString()
    const id = input.id ?? `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const visibility = input.visibility ?? 'private'
    const sharedWithOwner = input.sharedWithOwner ?? false
    const status: LifeEventStatus = input.status ?? 'done'
    const reason = input.reason ?? ''

    this.db
      .prepare(
        `INSERT OR REPLACE INTO life_events
         (id, kind, platform, title, summary, status, reason, mood_impact, visibility, shared_with_owner, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.kind,
        input.platform,
        input.title,
        input.summary,
        status,
        reason,
        input.moodImpact ?? 'neutral',
        visibility,
        sharedWithOwner ? 1 : 0,
        now,
      )

    return {
      id,
      kind: input.kind,
      platform: input.platform,
      title: input.title,
      summary: input.summary,
      status,
      ...(reason ? { reason } : {}),
      moodImpact: input.moodImpact ?? 'neutral',
      visibility,
      sharedWithOwner,
      createdAt: now,
    }
  }

  listLifeEvents(limit = 20): LifeEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM life_events ORDER BY created_at DESC LIMIT ?')
      .all(Math.max(1, limit)) as Array<Record<string, unknown>>
    return rows.map(mapLifeEventRow)
  }

  listUnsharedLifeEvents(limit = 10): LifeEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM life_events WHERE shared_with_owner = 0 ORDER BY created_at DESC LIMIT ?')
      .all(Math.max(1, limit)) as Array<Record<string, unknown>>
    return rows.map(mapLifeEventRow)
  }

  markLifeEventShared(id: string): void {
    this.db.prepare('UPDATE life_events SET shared_with_owner = 1 WHERE id = ?').run(id)
  }

  // ── Roam History ───────────────────────────────────────────────────────────

  recordRoam(input: NewRoamEntryInput): RoamHistoryRecord {
    const now = new Date().toISOString()
    const shared = input.sharedWithOwner ?? input.action === 'shared'
    const res = this.db
      .prepare(
        `INSERT INTO roam_history
         (platform, item_id, url, title, author, summary, action, shared_with_owner, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.platform,
        input.itemId,
        input.url,
        input.title,
        input.author,
        input.summary,
        input.action,
        shared ? 1 : 0,
        now,
      )

    return {
      id: Number(res.lastInsertRowid),
      platform: input.platform,
      itemId: input.itemId,
      url: input.url,
      title: input.title,
      author: input.author,
      summary: input.summary,
      action: input.action,
      createdAt: now,
    }
  }

  listRoamHistory(opts: { platform?: PlatformId; unsharedOnly?: boolean; limit?: number } = {}): RoamHistoryRecord[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (opts.platform) {
      clauses.push('platform = ?')
      params.push(opts.platform)
    }
    if (opts.unsharedOnly) {
      clauses.push('shared_with_owner = 0')
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    params.push(Math.max(1, opts.limit ?? 20))
    const rows = this.db
      .prepare(`SELECT * FROM roam_history ${where} ORDER BY id DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>
    return rows.map(mapRoamRow)
  }

  countTodayRoamActions(
    platform: PlatformId,
    action: RoamHistoryRecord['action'],
    now: Date = new Date(),
  ): number {
    const startOfDay = new Date(now)
    startOfDay.setUTCHours(0, 0, 0, 0)
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS cnt FROM roam_history WHERE platform = ? AND action = ? AND created_at >= ?',
      )
      .get(platform, action, startOfDay.toISOString()) as { cnt?: number } | undefined
    return Number(row?.cnt ?? 0)
  }

  markRoamItemsSharedByText(text: string): void {
    const unshared = this.db
      .prepare('SELECT id, item_id, url, title FROM roam_history WHERE shared_with_owner = 0 ORDER BY id DESC LIMIT 50')
      .all() as Array<{ id: number; item_id: string; url: string; title: string }>
    const update = this.db.prepare('UPDATE roam_history SET shared_with_owner = 1 WHERE id = ?')
    for (const row of unshared) {
      if (
        (row.url && text.includes(row.url)) ||
        (row.item_id && row.item_id.length >= 6 && text.includes(row.item_id)) ||
        (row.title && row.title.length >= 6 && text.includes(row.title))
      ) {
        update.run(row.id)
      }
    }
  }

  // ── Social Messages ────────────────────────────────────────────────────────

  recordInboundBatch(events: InboundSocialEvent[], combine: (events: InboundSocialEvent[]) => InboundSocialEvent) {
    const claim = this.db.prepare('INSERT OR IGNORE INTO inbound_receipts (umo, raw_id) VALUES (?, ?)')
    return this.db.transaction(() => {
      const fresh = events.filter((event) => !event.rawId || claim.run(event.umo, event.rawId).changes > 0)
      if (!fresh.length) return null
      const event = combine(fresh)
      const message = this.recordSocialMessage({
        ...event,
        direction: 'inbound',
        content: event.text,
        media: event.imageUrls,
      })
      return { event, message }
    })()
  }

  listConversationMessages(umo: string, limit: number, beforeId = Number.MAX_SAFE_INTEGER): SocialMessageRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM social_messages WHERE umo = ? AND id < ? ORDER BY id DESC LIMIT ?',
    ).all(umo, beforeId, limit) as Array<Record<string, unknown>>
    return rows.map(mapMessageRow).reverse()
  }

  hasOutboundAfter(umo: string, afterId: number): boolean {
    return Boolean(this.db.prepare(
      "SELECT 1 FROM social_messages WHERE umo = ? AND id > ? AND direction = 'outbound' LIMIT 1",
    ).get(umo, afterId))
  }

  recordSocialMessage(input: NewSocialMessageInput): SocialMessageRecord {
    const now = new Date().toISOString()
    const media = input.media ?? []
    const res = this.db
      .prepare(
        `INSERT INTO social_messages
         (platform, umo, direction, sender_id, content, media_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.platform,
        input.umo,
        input.direction,
        input.senderId,
        input.content,
        JSON.stringify(media),
        now,
      )

    if (input.direction === 'outbound') {
      this.markRoamItemsSharedByText(input.content)
    }

    return {
      id: Number(res.lastInsertRowid),
      platform: input.platform,
      umo: input.umo,
      direction: input.direction,
      senderId: input.senderId,
      content: input.content,
      media,
      createdAt: now,
    }
  }

  listRecentMessages(limit = 20, platform?: PlatformId): SocialMessageRecord[] {
    const sql = platform
      ? 'SELECT * FROM social_messages WHERE platform = ? ORDER BY id DESC LIMIT ?'
      : 'SELECT * FROM social_messages ORDER BY id DESC LIMIT ?'
    const rows = (platform
      ? this.db.prepare(sql).all(platform, Math.max(1, limit))
      : this.db.prepare(sql).all(Math.max(1, limit))) as Array<Record<string, unknown>>
    return rows.map(mapMessageRow).reverse()
  }

  // ── Promises ───────────────────────────────────────────────────────────────

  createPromise(input: NewPromiseInput): PromiseRecord {
    const now = new Date().toISOString()
    const id = input.id ?? `prm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const preferredPlatform = input.preferredPlatform ?? 'qq'
    this.db
      .prepare(
        `INSERT INTO promises (id, content, due_at, preferred_platform, status, created_at, fulfilled_at)
         VALUES (?, ?, ?, ?, 'pending', ?, NULL)`,
      )
      .run(id, input.content, input.dueAt, preferredPlatform, now)

    return {
      id,
      content: input.content,
      dueAt: input.dueAt,
      preferredPlatform,
      status: 'pending',
      createdAt: now,
      fulfilledAt: null,
    }
  }

  listPromises(status?: PromiseRecord['status'], limit = 20): PromiseRecord[] {
    const sql = status
      ? 'SELECT * FROM promises WHERE status = ? ORDER BY due_at ASC LIMIT ?'
      : 'SELECT * FROM promises ORDER BY due_at ASC LIMIT ?'
    const rows = (status
      ? this.db.prepare(sql).all(status, Math.max(1, limit))
      : this.db.prepare(sql).all(Math.max(1, limit))) as Array<Record<string, unknown>>
    return rows.map(mapPromiseRow)
  }

  listDuePromises(nowIso: string = new Date().toISOString()): PromiseRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM promises WHERE status = 'pending' AND due_at <= ? ORDER BY due_at ASC")
      .all(nowIso) as Array<Record<string, unknown>>
    return rows.map(mapPromiseRow)
  }

  fulfillPromise(id: string): boolean {
    const now = new Date().toISOString()
    const res = this.db
      .prepare("UPDATE promises SET status = 'fulfilled', fulfilled_at = ? WHERE id = ? AND status = 'pending'")
      .run(now, id)
    return res.changes > 0
  }

  cancelPromise(id: string): boolean {
    const res = this.db
      .prepare("UPDATE promises SET status = 'cancelled' WHERE id = ? AND status = 'pending'")
      .run(id)
    return res.changes > 0
  }

  // ── Key-Value State ────────────────────────────────────────────────────────

  private getJson<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value_json FROM kv_state WHERE key = ?').get(key) as
      | { value_json: string }
      | undefined
    if (!row) return fallback
    try {
      return JSON.parse(row.value_json) as T
    } catch {
      return fallback
    }
  }

  private setJson(key: string, value: unknown): void {
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), now)
  }

  getMoodState(): MoodState {
    return this.getJson<MoodState>('mood_state', {
      mood: '平静放松',
      energy: 75,
      activity: '刚打开手机看看消息',
      updatedAt: new Date().toISOString(),
    })
  }

  setMoodState(partial: Partial<Omit<MoodState, 'updatedAt'>>): MoodState {
    const prev = this.getMoodState()
    const next: MoodState = {
      mood: partial.mood ?? prev.mood,
      energy:
        partial.energy !== undefined
          ? Math.max(0, Math.min(100, Math.round(partial.energy)))
          : prev.energy,
      activity: partial.activity ?? prev.activity,
      updatedAt: new Date().toISOString(),
    }
    this.setJson('mood_state', next)
    return next
  }

  getRelationshipState(): RelationshipState {
    return this.getJson<RelationshipState>('relationship_state', {
      stage: 'familiar',
      intimacy: 60,
      updatedAt: new Date().toISOString(),
    })
  }

  setRelationshipState(stage: RelationshipStage, intimacy: number): RelationshipState {
    const next: RelationshipState = {
      stage,
      intimacy: Math.max(0, Math.min(100, Math.round(intimacy))),
      updatedAt: new Date().toISOString(),
    }
    this.setJson('relationship_state', next)
    return next
  }

  getProactiveState(): ProactiveState {
    return this.getJson<ProactiveState>('proactive_state', {
      lastContactAt: null,
      lastContactByPlatform: {},
      lastRoamAt: null,
      lastRoamPlatform: null,
    })
  }

  recordContact(platform: PlatformId, at: Date = new Date()): ProactiveState {
    const prev = this.getProactiveState()
    const iso = at.toISOString()
    const next: ProactiveState = {
      ...prev,
      lastContactAt: iso,
      lastContactByPlatform: {
        ...prev.lastContactByPlatform,
        [platform]: iso,
      },
    }
    this.setJson('proactive_state', next)
    return next
  }

  recordRoamTick(platform: PlatformId, at: Date = new Date()): ProactiveState {
    const prev = this.getProactiveState()
    const next: ProactiveState = {
      ...prev,
      lastRoamAt: at.toISOString(),
      lastRoamPlatform: platform,
    }
    this.setJson('proactive_state', next)
    return next
  }

  getDshSessionId(): string | null {
    const data = this.getJson<{ sessionId: string | null }>('dsh_session', { sessionId: null })
    return data.sessionId
  }

  setDshSessionId(sessionId: string | null): void {
    this.setJson('dsh_session', { sessionId })
  }

  getConversationScope(sessionId?: string): ConversationScope | undefined {
    if (!sessionId) return undefined
    return this.getJson<ConversationScope | null>(`conversation_turn:${sessionId}`, null) ?? undefined
  }

  setConversationScope(sessionId: string, scope: ConversationScope | null): void {
    const key = `conversation_turn:${sessionId}`
    if (scope) {
      this.setJson(key, scope)
    } else {
      this.db.prepare('DELETE FROM kv_state WHERE key = ?').run(key)
    }
  }

  getConversationContinuation(umo: string): ConversationContinuation | null {
    return this.getJson(`conversation_continuation:${umo}`, null)
  }

  setConversationContinuation(umo: string, continuation: ConversationContinuation | null): void {
    const key = `conversation_continuation:${umo}`
    if (continuation) this.setJson(key, continuation)
    else this.db.prepare('DELETE FROM kv_state WHERE key = ?').run(key)
  }

  getRoamSessionId(): string | null {
    const data = this.getJson<{ sessionId: string | null }>('roam_session', { sessionId: null })
    return data.sessionId
  }

  setRoamSessionId(sessionId: string | null): void {
    this.setJson('roam_session', { sessionId })
  }

  getRoamSessionTurns(): number {
    return this.getJson<{ turns: number }>('roam_session_turns', { turns: 0 }).turns
  }

  incrementRoamSessionTurns(): number {
    const next = this.getRoamSessionTurns() + 1
    this.setJson('roam_session_turns', { turns: next })
    return next
  }

  resetRoamSessionTurns(): void {
    this.setJson('roam_session_turns', { turns: 0 })
  }

  getDriveState(): DriveState {
    const stored = this.getJson<Partial<DriveState>>('drive_state', {})
    return {
      boredom: stored.boredom ?? 30,
      loneliness: stored.loneliness ?? 25,
      irritation: stored.irritation ?? 0,
      shareUrge: stored.shareUrge ?? 15,
      energy: stored.energy ?? 80,
      lastTickAt: stored.lastTickAt ?? new Date().toISOString(),
      unansweredOutboundSince: stored.unansweredOutboundSince ?? null,
      consecutiveIdleWakes: stored.consecutiveIdleWakes ?? 0,
    }
  }

  setDriveState(next: DriveState): DriveState {
    this.setJson('drive_state', next)
    return next
  }

  getContextOverlay(now: Date = new Date()): ContextOverlay | null {
    const data = this.getJson<ContextOverlay | null>('context_overlay', null)
    if (!data) return null
    if (data.expiresAt && new Date(data.expiresAt).getTime() <= now.getTime()) {
      return null
    }
    return data
  }

  setContextOverlay(overlay: ContextOverlay | null): void {
    this.setJson('context_overlay', overlay)
  }
}

function mapMemoryRow(row: Record<string, unknown>): MemoryRecord {
  return {
    id: Number(row.id),
    category: String(row.category),
    content: String(row.content),
    importance: Number(row.importance),
    tags: JSON.parse(String(row.tags_json ?? '[]')) as string[],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

function mapLifeEventRow(row: Record<string, unknown>): LifeEventRecord {
  const rawStatus = String(row.status ?? 'done')
  const status: LifeEventStatus =
    rawStatus === 'planned' || rawStatus === 'skipped' ? rawStatus : 'done'
  const reason = row.reason ? String(row.reason) : ''
  return {
    id: String(row.id),
    kind: String(row.kind),
    platform: String(row.platform) as LifeEventRecord['platform'],
    title: String(row.title),
    summary: String(row.summary),
    status,
    ...(reason ? { reason } : {}),
    moodImpact: String(row.mood_impact),
    visibility: row.visibility === 'public' ? 'public' : 'private',
    sharedWithOwner: Number(row.shared_with_owner) === 1,
    createdAt: String(row.created_at),
  }
}

function mapRoamRow(row: Record<string, unknown>): RoamHistoryRecord {
  return {
    id: Number(row.id),
    platform: String(row.platform) as PlatformId,
    itemId: String(row.item_id),
    url: String(row.url),
    title: String(row.title),
    author: String(row.author),
    summary: String(row.summary),
    action: String(row.action) as RoamHistoryRecord['action'],
    createdAt: String(row.created_at),
  }
}

function mapMessageRow(row: Record<string, unknown>): SocialMessageRecord {
  return {
    id: Number(row.id),
    platform: String(row.platform) as PlatformId,
    umo: String(row.umo),
    direction: String(row.direction) as MessageDirection,
    senderId: String(row.sender_id),
    content: String(row.content),
    media: JSON.parse(String(row.media_json ?? '[]')) as string[],
    createdAt: String(row.created_at),
  }
}

function mapPromiseRow(row: Record<string, unknown>): PromiseRecord {
  return {
    id: String(row.id),
    content: String(row.content),
    dueAt: String(row.due_at),
    preferredPlatform: String(row.preferred_platform) as PlatformId,
    status: String(row.status) as PromiseRecord['status'],
    createdAt: String(row.created_at),
    fulfilledAt: row.fulfilled_at ? String(row.fulfilled_at) : null,
  }
}
