import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Script } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserManager } from '../src/browser/browser-manager.js'
import { buildCalendarContext, WorldContextService } from '../src/life/world-context.js'
import { LivingStore } from '../src/storage/living-store.js'
import { DashboardServer } from '../src/web/dashboard-server.js'
import { createTestConfig, createTestPersona } from './fixtures.js'

describe('WorldContext, DashboardServer & BrowserManager Lock', () => {
  let tmpDir: string | null = null
  let store: LivingStore | null = null
  let dashboard: DashboardServer | null = null

  afterEach(async () => {
    if (dashboard) {
      await dashboard.stop()
      dashboard = null
    }
    store?.close()
    store = null
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = null
    }
  })

  it('builds lunar/holiday calendar context and fetches Open-Meteo weather with graceful fallback', async () => {
    // 2026-09-25 UTC+8 is Mid-Autumn Festival (八月十五)
    const midAutumn = buildCalendarContext(new Date('2026-09-25T12:00:00+08:00'), 8)
    expect(midAutumn.lunarDate).toBe('农历八月十五')
    expect(midAutumn.holidayName).toBe('中秋节')
    expect(midAutumn.isWeekend).toBe(false)

    // 2026-10-03 UTC+8 is Saturday
    const saturday = buildCalendarContext(new Date('2026-10-03T12:00:00+08:00'), 8)
    expect(saturday.isWeekend).toBe(true)
    expect(saturday.weekdayLabel).toBe('周六')

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          current: {
            temperature_2m: 21.4,
            apparent_temperature: 18.8,
            weather_code: 61,
          },
        }),
      ),
    )

    const svc = new WorldContextService(
      { enabled: true, city: '杭州', weatherCacheMinutes: 60, timeoutMs: 3000 },
      '杭州',
      8,
      fetchMock as unknown as typeof fetch,
    )
    const snap = await svc.fetchSnapshot(new Date('2026-09-25T12:00:00+08:00'))
    expect(snap.weatherText).toBe('小雨')
    expect(snap.temperatureC).toBe(21.4)
    expect(snap.summaryText).toContain('杭州当前天气：小雨 21.4°C')
    expect(snap.summaryText).toContain('中秋节')

    // Network error falls back to calendar context without throwing
    const offlineSvc = new WorldContextService(
      { enabled: true, city: '杭州', weatherCacheMinutes: 60, timeoutMs: 3000 },
      '杭州',
      8,
      vi.fn(async () => {
        throw new Error('network down')
      }) as unknown as typeof fetch,
    )
    const offlineSnap = await offlineSvc.fetchSnapshot(new Date('2026-09-25T12:00:00+08:00'))
    expect(offlineSnap.weatherText).toBeUndefined()
    expect(offlineSnap.summaryText).toContain('中秋节')
  })

  it('serves state, updates live overrides & life event statuses, and enforces authToken on DashboardServer', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dash-test-'))
    const cfg = createTestConfig(tmpDir)
    const persona = createTestPersona()
    store = new LivingStore(':memory:')
    store.setDshSessionId('main-sess-42')
    const evt = store.addLifeEvent({
      id: 'evt-dash-1',
      kind: 'daily_experience',
      platform: 'offline',
      title: '想去江边散步',
      summary: '傍晚去吹吹风',
      status: 'planned',
    })
    store.recordDecisionLog({
      kind: 'wakeup',
      source: 'laya',
      shouldWake: false,
      impulse: 'rest',
      tone: 'calm',
      summary: '测试决策日志',
      drives: store.getDriveState(),
    })

    dashboard = new DashboardServer({
      config: cfg,
      persona,
      store,
      host: '127.0.0.1',
      port: 0,
      authToken: 'secret-dash-token',
    })
    const { url } = await dashboard.start()

    // HTML index loads without auth
    const htmlRes = await fetch(url)
    expect(htmlRes.status).toBe(200)
    expect(await htmlRes.text()).toContain('活人伴侣控制台')

    // API rejects unauthenticated call
    const unauthRes = await fetch(`${url}/api/state`)
    expect(unauthRes.status).toBe(401)

    const authHeaders = {
      authorization: 'Bearer secret-dash-token',
      'content-type': 'application/json',
    }

    const stateRes = await fetch(`${url}/api/state`, { headers: authHeaders })
    expect(stateRes.status).toBe(200)
    const stateJson = (await stateRes.json()) as {
      ok: boolean
      dshSessionId: string
      decisionLogs: unknown[]
    }
    expect(stateJson.ok).toBe(true)
    expect(stateJson.dshSessionId).toBe('main-sess-42')
    expect(stateJson.decisionLogs).toHaveLength(1)

    // Update settings + bind current session
    const patchRes = await fetch(`${url}/api/settings`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        observeMode: true,
        onlyBoundSessions: true,
        bindCurrentSession: true,
        features: { publicPosting: false },
      }),
    })
    expect(patchRes.status).toBe(200)
    expect(store.getRuntimeOverrides()).toMatchObject({
      observeMode: true,
      onlyBoundSessions: true,
      boundSessionIds: ['main-sess-42'],
      features: { publicPosting: false },
    })

    // Transition life event status from dashboard
    const lifeRes = await fetch(`${url}/api/life-events/${evt.id}/status`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ status: 'done', reason: '散步回来了' }),
    })
    expect(lifeRes.status).toBe(200)
    const lifeJson = (await lifeRes.json()) as { lifeEvent: { status: string; reason?: string } }
    expect(lifeJson.lifeEvent.status).toBe('done')
    expect(lifeJson.lifeEvent.reason).toBe('散步回来了')
  })

  it('lists authenticated reply summaries and reviews a delivery issue without changing its send state', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-reply-panel-'))
    const cfg = createTestConfig(tmpDir)
    store = new LivingStore(':memory:')
    const now = Date.now()
    store.recordSocialMessage({ platform: 'qq', umo: 'qq:private:10086', senderId: 'self',
      direction: 'outbound', content: '模拟已发送的私聊' })
    const add = (id: number) => {
      store!.replies.add(id, {
        platform: 'qq', umo: 'qq:private:unlisted-test-id', senderId: 'unlisted-test-sender',
        rawId: 'test-platform-receipt', text: 'private-inbound-body', receivedAt: new Date(now).toISOString(),
      }, now, now)
    }
    add(101)
    expect(store.replies.claimGeneration(101, now)).toBe(true)
    expect(store.replies.prepare(101, {
      payload: { text: 'private-reply-body', stickerId: 'private-asset-key' },
      rhythm: cfg.rhythm, pace: 'natural',
    }, now)).toBe(true)
    expect(store.replies.beginPart(101, 0, now)).toBe(true)
    expect(store.replies.confirmPart(101, 0, now)).toBe(true)
    expect(store.replies.beginPart(101, 1, now)).toBe(true)
    store.replies.fail(101, 'sending', false, now, 'platform_send')
    add(102)
    expect(store.replies.claimGeneration(102, now)).toBe(true)
    store.replies.fail(102, 'generating', true, now, 'generation_error')
    add(103)
    expect(store.replies.claimGeneration(103, now)).toBe(true)
    expect(store.replies.prepare(103, {
      payload: { text: 'observed-only-body' }, rhythm: cfg.rhythm, pace: 'natural', observeOnly: true,
    }, now)).toBe(true)
    expect(store.replies.finish(103, 'ready', now, 'observed')).toBe(true)

    dashboard = new DashboardServer({
      config: cfg, persona: createTestPersona(), store, host: '127.0.0.1', port: 0,
      authToken: 'test-dashboard-token',
    })
    const { url } = await dashboard.start()
    const auth = { authorization: 'Bearer test-dashboard-token' }
    const read = (filter: string) => fetch(`${url}/api/replies?filter=${filter}`, { headers: auth })
    const review = (id: number, options: RequestInit = {}) => fetch(`${url}/api/replies/${id}/review`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ reviewed: true }),
      ...options,
    })

    expect((await fetch(`${url}/api/replies`)).status).toBe(401)
    expect((await review(101, { headers: { 'content-type': 'application/json' } })).status).toBe(401)
    expect((await read('invalid')).status).toBe(400)
    const pending = await read('active')
    expect(await pending.json()).toMatchObject({
      replies: [{ id: 102, state: 'pending', failures: 1, retryAt: now + 5000 }],
    })
    const attention = await read('attention')
    expect(attention.headers.get('cache-control')).toBe('no-store')
    const serialized = await attention.text()
    expect(serialized).not.toMatch(/private-|unlisted-test|test-platform-receipt/)
    expect(JSON.parse(serialized)).toEqual({
      ok: true,
      replies: [{ id: 101, state: 'unknown', platform: 'qq', arrivedAt: now, updatedAt: now,
        confirmedParts: 1, failures: 1, retryAt: null, outcome: 'platform_send', reviewedAt: null }],
    })
    expect(await (await read('recent')).json()).toMatchObject({
      replies: [expect.objectContaining({ id: 103, outcome: 'observed', confirmedParts: 0 }), expect.anything(), expect.anything()],
    })
    expect((await review(102)).status).toBe(409)
    expect((await review(999)).status).toBe(404)
    expect((await review(101, { body: '{}' })).status).toBe(400)
    expect((await review(101, { headers: { ...auth, 'content-type': 'text/plain' } })).status).toBe(400)

    const html = await (await fetch(url)).text()
    expect(html).toContain('回复进度')
    expect(html).toContain('待核对')
    const script = new Script(html.match(/<script>([\s\S]*?)<\/script>/)![1]!)
    interface ElementStub {
      innerHTML: string
      textContent: string
      value: string
      listeners: Map<string, (event?: unknown) => void | Promise<void>>
      addEventListener: (name: string, handler: (event?: unknown) => void | Promise<void>) => void
    }
    const elements = new Map<string, ElementStub>()
    const getElementById = (id: string): ElementStub => {
      const existing = elements.get(id)
      if (existing) return existing
      const listeners: ElementStub['listeners'] = new Map()
      const element: ElementStub = {
        innerHTML: '', textContent: '', value: id === 'replyFilter' ? 'attention' : '',
        listeners, addEventListener: (name, handler) => { listeners.set(name, handler) },
      }
      elements.set(id, element)
      return element
    }
    script.runInNewContext({
      document: { getElementById },
      localStorage: { getItem: () => 'test-dashboard-token' },
      fetch: (pathname: string, options: RequestInit) => fetch(url + pathname, options),
      setInterval: () => undefined,
      console,
    })
    await vi.waitFor(() => expect(elements.get('repliesPanel')?.innerHTML).toContain('已确认 1 段'))
    expect(elements.get('repliesPanel')?.innerHTML).toContain('标为已核对')
    await vi.waitFor(() => expect(elements.get('messagesPanel')?.innerHTML).toContain('模拟已发送的私聊'))
    await elements.get('repliesPanel')!.listeners.get('click')!({
      target: { closest: () => ({ disabled: false, dataset: { reviewId: '101' } }) },
    })
    expect(elements.get('replyFeedback')?.textContent).toContain('已标为核对完成')
    expect(elements.get('repliesPanel')?.innerHTML).toContain('没有回复记录')
    expect((await review(101)).status).toBe(200)
    expect(await (await read('reviewed')).json()).toMatchObject({
      replies: [{ id: 101, state: 'unknown', confirmedParts: 1, reviewedAt: expect.any(Number) }],
    })
    expect(store.replies.get(101)).toMatchObject({ state: 'unknown', cursor: 1 })
    expect(store.replies.due(now + 60_000)).toEqual([102])
  })

  it('recovers stale BrowserManager profile locks and blocks live cross-process contention', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-browser-lock-'))
    const cfg = createTestConfig(tmpDir)
    const closeSpy = vi.fn(async () => undefined)
    const fakeLauncher = vi.fn(async () => ({
      newPage: async () => ({
        setDefaultTimeout: () => undefined,
        close: async () => undefined,
      }),
      pages: () => [],
      cookies: async () => [],
      on: () => undefined,
      once: () => undefined,
      close: closeSpy,
    }))

    const bm = new BrowserManager(
      cfg.storage.browserProfilesDir,
      cfg.browser,
      fakeLauncher as never,
      { lockTimeoutMs: 120 },
    )
    const lockPath = bm.getLockPath('bilibili')
    fs.mkdirSync(cfg.storage.browserProfilesDir, { recursive: true })

    // 1. Stale dead-PID lock is automatically cleared and cleaned up after withPage
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 9999999, createdAt: new Date().toISOString() }),
      'utf8',
    )
    const val = await bm.withPage('bilibili', async () => 'ok')
    expect(val).toBe('ok')
    expect(fs.existsSync(lockPath)).toBe(false)
    expect(closeSpy).toHaveBeenCalledTimes(1)

    // 2. Live-PID lock blocks concurrent access with clear error
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
      'utf8',
    )
    await expect(bm.withPage('bilibili', async () => 'should-fail')).rejects.toThrow(
      /正被另一进程占用/,
    )
    fs.rmSync(lockPath, { force: true })
    await bm.closeAll()
  })
})
