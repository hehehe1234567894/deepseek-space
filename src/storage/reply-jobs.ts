import type Database from 'better-sqlite3'
import type { ReplyPace } from '../life/rhythm-engine.js'
import type { InboundSocialEvent, OutboundPayload, PlatformId, RhythmConfig } from '../types.js'

export interface SavedReply {
  payload: OutboundPayload
  rhythm: RhythmConfig
  pace: ReplyPace
  observeOnly?: boolean
}

type ReplyState = 'pending' | 'generating' | 'ready' | 'sending' | 'done' | 'failed' | 'unknown'
export type ReplyFilter = 'recent' | 'active' | 'attention' | 'reviewed'

export interface ReplySummary {
  id: number
  platform: PlatformId
  arrivedAt: number
  updatedAt: number
  state: ReplyState
  confirmedParts: number
  failures: number
  retryAt: number | null
  outcome: string | null
  reviewedAt: number | null
}

const REPLY_FILTERS: Record<ReplyFilter, string> = {
  recent: '',
  active: "WHERE state IN ('pending', 'generating', 'ready', 'sending')",
  attention: "WHERE state IN ('failed', 'unknown') AND reviewed_at IS NULL",
  reviewed: 'WHERE reviewed_at IS NOT NULL',
}

export interface ReplyJob {
  id: number
  event: InboundSocialEvent
  arrivedAt: number
  queuedAt: number
  state: ReplyState
  cursor: number
  failures: number
  reply: SavedReply | null
}

export class ReplyJobs {
  constructor(private readonly db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS reply_jobs (
        id INTEGER PRIMARY KEY,
        event_json TEXT NOT NULL,
        arrived_at INTEGER NOT NULL,
        queued_at INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending',
        reply_json TEXT,
        cursor INTEGER NOT NULL DEFAULT 0,
        failures INTEGER NOT NULL DEFAULT 0,
        may_have_side_effects INTEGER NOT NULL DEFAULT 0,
        due_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        outcome TEXT,
        reviewed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_reply_jobs_due ON reply_jobs(state, due_at, id);
    `)
    db.transaction(() => {
      const columns = db.pragma('table_info(reply_jobs)') as Array<{ name: string }>
      if (!columns.some(({ name }) => name === 'reviewed_at')) {
        db.exec('ALTER TABLE reply_jobs ADD COLUMN reviewed_at INTEGER')
      }
    }).immediate()
  }

  listSummaries(filter: ReplyFilter, limit = 25): ReplySummary[] {
    const bounded = Number.isSafeInteger(limit) ? Math.min(100, Math.max(1, limit)) : 25
    return this.db.prepare(`SELECT id, json_extract(event_json, '$.platform') AS platform,
      arrived_at AS arrivedAt, updated_at AS updatedAt, state, cursor AS confirmedParts, failures,
      CASE WHEN state IN ('pending', 'ready') AND failures > 0 THEN due_at END AS retryAt,
      outcome, reviewed_at AS reviewedAt FROM reply_jobs ${REPLY_FILTERS[filter]}
      ORDER BY updated_at DESC, id DESC LIMIT ?`).all(bounded) as ReplySummary[]
  }

  review(id: number, now: number): 'reviewed' | 'missing' | 'not_reviewable' {
    const result = this.db.prepare(`UPDATE reply_jobs SET reviewed_at = COALESCE(reviewed_at, ?)
      WHERE id = ? AND state IN ('failed', 'unknown')`).run(now, id)
    if (result.changes) return 'reviewed'
    return this.db.prepare('SELECT 1 FROM reply_jobs WHERE id = ?').get(id) ? 'not_reviewable' : 'missing'
  }

  add(id: number, event: InboundSocialEvent, arrivedAt: number, queuedAt: number): void {
    this.db.prepare(`INSERT INTO reply_jobs (id, event_json, arrived_at, queued_at, due_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, JSON.stringify(event), arrivedAt, queuedAt, queuedAt, queuedAt)
  }

  get(id: number): ReplyJob | null {
    const row = this.db.prepare('SELECT * FROM reply_jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return row ? {
      id, event: JSON.parse(String(row.event_json)), arrivedAt: Number(row.arrived_at),
      queuedAt: Number(row.queued_at), cursor: Number(row.cursor), failures: Number(row.failures), state: row.state as ReplyState,
      reply: row.reply_json ? JSON.parse(String(row.reply_json)) : null,
    } : null
  }

  due(now: number): number[] {
    // Recover unstarted work. An interrupted platform request may have been delivered.
    this.db.prepare(`UPDATE reply_jobs SET state = 'unknown', outcome = 'interrupted', updated_at = ?
                     WHERE state IN ('generating', 'sending') AND updated_at < ?`)
      .run(now, now - 15 * 60_000)
    const rows = this.db.prepare(`SELECT id FROM reply_jobs WHERE state IN ('pending', 'ready') AND due_at <= ?
                                 ORDER BY id LIMIT 10`).all(now) as Array<{ id: number }>
    return rows.map(({ id }) => id)
  }

  rejectUnauthorized(id: number, now: number): void {
    this.db.prepare(`UPDATE reply_jobs SET state = 'failed', outcome = 'unauthorized', updated_at = ?
                     WHERE id = ? AND state IN ('pending', 'ready')`).run(now, id)
  }

  claimGeneration(id: number, now: number): boolean {
    return this.db.prepare(`UPDATE reply_jobs SET state = 'generating', updated_at = ?
                            WHERE id = ? AND state = 'pending' AND due_at <= ?`)
      .run(now, id, now).changes === 1
  }

  noteSideEffect(id: number): void {
    this.db.prepare("UPDATE reply_jobs SET may_have_side_effects = 1 WHERE id = ? AND state = 'generating'").run(id)
  }

  prepare(id: number, reply: SavedReply, now: number): boolean {
    return this.db.prepare(`UPDATE reply_jobs SET state = 'ready', reply_json = ?, due_at = ?, updated_at = ?, failures = 0, outcome = NULL
                            WHERE id = ? AND state = 'generating'`)
      .run(JSON.stringify(reply), now, now, id).changes === 1
  }

  beginPart(id: number, cursor: number, now: number): boolean {
    return this.db.prepare(`UPDATE reply_jobs SET state = 'sending', updated_at = ?
                            WHERE id = ? AND state = 'ready' AND cursor = ? AND due_at <= ?`)
      .run(now, id, cursor, now).changes === 1
  }

  confirmPart(id: number, cursor: number, now: number): boolean {
    return this.db.prepare(`UPDATE reply_jobs SET state = 'ready', cursor = cursor + 1, failures = 0, updated_at = ?, outcome = NULL
                            WHERE id = ? AND state = 'sending' AND cursor = ?`)
      .run(now, id, cursor).changes === 1
  }

  finish(id: number, state: 'generating' | 'ready' | 'sending', now: number, outcome?: 'observed'): boolean {
    return this.db.prepare("UPDATE reply_jobs SET state = 'done', outcome = ?, updated_at = ? WHERE id = ? AND state = ?")
      .run(outcome ?? null, now, id, state).changes === 1
  }

  fail(id: number, stage: 'generating' | 'sending', knownSafe: boolean, now: number, outcome: string): void {
    const retryState = stage === 'generating' ? 'pending' : 'ready'
    this.db.prepare(`UPDATE reply_jobs
      SET state = CASE
            WHEN ? = 0 OR (state = 'generating' AND may_have_side_effects = 1) THEN 'unknown'
            WHEN failures >= 2 THEN 'failed'
            ELSE ? END,
          failures = failures + 1, due_at = ? + 5000 * (failures + 1), updated_at = ?, outcome = ?
      WHERE id = ? AND state = ?`)
      .run(Number(knownSafe), retryState, now, now, outcome, id, stage)
  }
}
