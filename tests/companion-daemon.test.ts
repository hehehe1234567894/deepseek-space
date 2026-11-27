import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { CompanionDaemon } from '../src/daemon/companion-daemon.js'
import { DecisionEngine } from '../src/life/decision-engine.js'
import { VisionDescriber } from '../src/life/vision-describer.js'
import { LivingStore } from '../src/storage/living-store.js'

describe('CompanionDaemon', () => {
  let tmpDir: string | null = null

  afterEach(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = null
    }
  })

  it('handles inbound QQ messages through DSH session and delivers paced replies without duplicating', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-daemon-test-'))
    const personaFile = path.join(tmpDir, 'persona.yaml')
    const configFile = path.join(tmpDir, 'config.yaml')
    fs.copyFileSync(path.resolve('persona.example.yaml'), personaFile)
    fs.writeFileSync(
      configFile,
      [
        'persona:',
        `  file: "${personaFile}"`,
        'storage:',
        `  sqlitePath: "${path.join(tmpDir, 'daemon.sqlite')}"`,
        `  browserProfilesDir: "${path.join(tmpDir, 'profiles')}"`,
        'owner:',
        '  name: "主人"',
        '  channels:',
        '    qq: "10086"',
        '    bilibiliUid: "998877"',
        'platforms:',
        '  qq:',
        '    enabled: true',
        '    mode: "onebot_v11"',
        '    onebotWsUrl: ""',
        '    onebotHttpUrl: "http://127.0.0.1:3999"',
        '    enableQzoneBrowser: false',
        'rhythm:',
        '  mode: "instant"',
        '  allowMultiMessage: true',
        '  typingEnabled: false',
        'proactive:',
        '  enabled: false',
      ].join('\n'),
      'utf8',
    )

    const runSpy = vi.fn(async (input: string) => ({
      sessionId: 'sess-test-1',
      finalResponse: '第一条回你。|||第二条告诉你！',
      finishReason: 'stop',
      events: [],
      notifications: [{ method: 'mock', params: { input } }],
    }))

    const fakeHarness = {
      start: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      resumeSession: vi.fn(async (id: string) => ({ id, run: runSpy })),
      session: vi.fn((id?: string) => ({ id: id ?? 'sess-test-1', run: runSpy })),
    } as unknown as DeepSeekHarness

    const sentPayloads: string[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes('/send_private_msg')) {
        sentPayloads.push(String(init?.body ?? ''))
        return new Response(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 } }))
      }
      return new Response('{}')
    }) as typeof fetch

    const daemon = new CompanionDaemon({
      configPath: configFile,
      harnessFactory: () => fakeHarness,
      sleep: async () => undefined,
    })

    try {
      await daemon.start()
      await daemon.handleInboundEvent({
        platform: 'qq',
        umo: 'qq:private:10086',
        senderId: '10086',
        text: '今晚在干嘛呀',
        receivedAt: new Date().toISOString(),
      })

      expect(runSpy).toHaveBeenCalledTimes(1)
      expect(sentPayloads).toHaveLength(2)
      expect(sentPayloads[0]).toContain('第一条回你')
      expect(sentPayloads[1]).toContain('第二条告诉你')
    } finally {
      globalThis.fetch = originalFetch
      await daemon.stop()
    }
  })

  it('uses System 1 to skip idle heartbeats and routes roaming to isolated Worker session', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-daemon-heartbeat-'))
    const personaFile = path.join(tmpDir, 'persona.yaml')
    const configFile = path.join(tmpDir, 'config.yaml')
    fs.copyFileSync(path.resolve('persona.example.yaml'), personaFile)
    fs.writeFileSync(
      configFile,
      [
        'persona:',
        `  file: "${personaFile}"`,
        'storage:',
        `  sqlitePath: "${path.join(tmpDir, 'daemon.sqlite')}"`,
        `  browserProfilesDir: "${path.join(tmpDir, 'profiles')}"`,
        'owner:',
        '  name: "主人"',
        '  channels:',
        '    qq: "10086"',
        'platforms:',
        '  qq:',
        '    enabled: true',
        '    onebotWsUrl: ""',
        '    enableQzoneBrowser: false',
        'proactive:',
        '  enabled: true',
        '  quietHours: [0, 7]',
      ].join('\n'),
      'utf8',
    )

    const sessionRuns: Array<{ id: string; input: string }> = []
    let counter = 0
    const makeSession = (id?: string) => {
      const sid = id ?? `sess-${++counter}`
      return {
        id: sid,
        run: vi.fn(async (input: string) => {
          sessionRuns.push({ id: sid, input })
          return {
            sessionId: sid,
            finalResponse: '逛了一圈回来',
            finishReason: 'stop',
            events: [],
            notifications: [],
          }
        }),
      }
    }

    const fakeHarness = {
      start: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      resumeSession: vi.fn(async (id: string) => makeSession(id)),
      session: vi.fn((id?: string) => makeSession(id)),
    } as unknown as DeepSeekHarness

    const decisionMock = {
      evaluateInboundTone: vi.fn(async () => 'casual'),
      evaluateWakeup: vi
        .fn()
        .mockResolvedValueOnce({
          shouldWakeLlm: false,
          impulse: 'rest',
          emotionalTone: 'sleepy',
          targetPlatform: null,
          confidence: 0.9,
          source: 'laya',
          editedContextPrompt: '',
        })
        .mockResolvedValueOnce({
          shouldWakeLlm: true,
          impulse: 'roam_bilibili',
          emotionalTone: 'bored',
          targetPlatform: 'bilibili',
          confidence: 0.88,
          source: 'laya',
          editedContextPrompt: 'Laya注入：无聊了去B站看看独立游戏',
        }),
    } as unknown as DecisionEngine

    const daemon = new CompanionDaemon({
      configPath: configFile,
      harnessFactory: () => fakeHarness,
      decisionEngine: decisionMock,
      sleep: async () => undefined,
    })

    try {
      await daemon.start()
      // 1st heartbeat -> Laya says rest -> 0 LLM turns
      await daemon.runHeartbeat(new Date('2026-11-25T06:00:00.000Z'))
      expect(sessionRuns).toHaveLength(0)

      // 2nd heartbeat -> Laya says roam_bilibili -> runs on isolated Worker session (sess-2), not main (sess-1)
      await daemon.runHeartbeat(new Date('2026-11-25T07:00:00.000Z'))
      expect(sessionRuns).toHaveLength(1)
      expect(sessionRuns[0]?.id).toBe('sess-2')
      expect(sessionRuns[0]?.input).toContain('roam_bilibili')
    } finally {
      await daemon.stop()
    }
  })

  it('coalesces rapid burst messages via debounce, describes images with VisionDescriber, evolves relationship, and prevents duplicate observe logs', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-daemon-p0-'))
    const personaFile = path.join(tmpDir, 'persona.yaml')
    const configFile = path.join(tmpDir, 'config.yaml')
    const sqlitePath = path.join(tmpDir, 'daemon.sqlite')
    fs.copyFileSync(path.resolve('persona.example.yaml'), personaFile)
    fs.writeFileSync(
      configFile,
      [
        'persona:',
        `  file: "${personaFile}"`,
        'storage:',
        `  sqlitePath: "${sqlitePath}"`,
        `  browserProfilesDir: "${path.join(tmpDir, 'profiles')}"`,
        'owner:',
        '  name: "主人"',
        '  channels:',
        '    qq: "10086"',
        'platforms:',
        '  qq:',
        '    enabled: true',
        '    onebotWsUrl: ""',
        '    onebotHttpUrl: "http://127.0.0.1:3999"',
        '    enableQzoneBrowser: false',
        '  bilibili:',
        '    enabled: false',
        '  douyin:',
        '    enabled: false',
        'rhythm:',
        '  mode: "instant"',
        '  allowMultiMessage: false',
        '  typingEnabled: false',
        '  inboundDebounceMs: 35',
        'proactive:',
        '  enabled: false',
        'outbox:',
        '  observeMode: false',
      ].join('\n'),
      'utf8',
    )

    const seenPrompts: string[] = []
    const runSpy = vi.fn(async (input: string) => {
      seenPrompts.push(input)
      return {
        sessionId: 'sess-p0-1',
        finalResponse: '哈哈那只猫也太可爱了',
        finishReason: 'stop',
        events: [],
        notifications: [],
      }
    })

    const fakeHarness = {
      start: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      resumeSession: vi.fn(async (id: string) => ({ id, run: runSpy })),
      session: vi.fn((id?: string) => ({ id: id ?? 'sess-p0-1', run: runSpy })),
    } as unknown as DeepSeekHarness

    const visionFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '一只橘猫趴在键盘上打盹' } }],
        }),
      ),
    )
    const visionDescriber = new VisionDescriber(
      {
        enabled: true,
        baseUrl: 'https://vision.example/v1',
        apiKey: 'v-key',
        model: 'gpt-4o-mini',
        timeoutMs: 3000,
        maxImagesPerTurn: 2,
      },
      visionFetch as unknown as typeof fetch,
    )

    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (url: string | URL) => {
      if (String(url).includes('/send_private_msg')) {
        return new Response(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 101 } }))
      }
      return new Response('{}')
    }) as typeof fetch

    const daemon = new CompanionDaemon({
      configPath: configFile,
      harnessFactory: () => fakeHarness,
      visionDescriber,
      sleep: async () => undefined,
    })

    try {
      await daemon.start()
      const nowIso = new Date().toISOString()
      daemon.receiveInboundEvent({
        platform: 'qq',
        umo: 'qq:private:10086',
        senderId: '10086',
        text: '卧槽',
        receivedAt: nowIso,
      })
      daemon.receiveInboundEvent({
        platform: 'qq',
        umo: 'qq:private:10086',
        senderId: '10086',
        text: '你看这只猫',
        imageUrls: ['https://img.example/cat.jpg', 'https://img.example/labelled.gif'],
        stickerImageUrls: ['https://img.example/labelled.gif'],
        receivedAt: nowIso,
      })
      daemon.receiveInboundEvent({
        platform: 'qq',
        umo: 'qq:private:10086',
        senderId: '10086',
        text: '笑死我了想你',
        receivedAt: nowIso,
      })

      await vi.waitFor(() => {
        expect(runSpy).toHaveBeenCalledTimes(1)
      })
      // Give post-turn delivery & persistence a tick to finish
      await new Promise((r) => setTimeout(r, 30))

      expect(JSON.parse(seenPrompts[0]!.split('\n').at(-1)!)).toMatchObject({
        message: { text: '卧槽\n你看这只猫\n笑死我了想你' },
        attachments: [{ description: '一只橘猫趴在键盘上打盹' }],
      })
      expect(visionFetch).toHaveBeenCalledTimes(1)

      const verifyStore = new LivingStore(sqlitePath)
      expect(verifyStore.getRelationshipState().intimacy).toBe(61)
      verifyStore.close()
    } finally {
      globalThis.fetch = originalFetch
      await daemon.stop()
    }

    // Separate check: observeMode=true + tool-sent reply must NOT create duplicate [OBSERVE] rows
    const observeConfig = path.join(tmpDir, 'observe.yaml')
    const observeSqlite = path.join(tmpDir, 'observe.sqlite')
    fs.writeFileSync(
      observeConfig,
      [
        'persona:',
        `  file: "${personaFile}"`,
        'storage:',
        `  sqlitePath: "${observeSqlite}"`,
        `  browserProfilesDir: "${path.join(tmpDir, 'profiles')}"`,
        'owner:',
        '  name: "主人"',
        '  channels:',
        '    qq: "10086"',
        'platforms:',
        '  qq:',
        '    enabled: true',
        '    onebotWsUrl: ""',
        '    onebotHttpUrl: "http://127.0.0.1:3999"',
        '    enableQzoneBrowser: false',
        '  bilibili:',
        '    enabled: false',
        '  douyin:',
        '    enabled: false',
        'proactive:',
        '  enabled: false',
        'outbox:',
        '  observeMode: true',
      ].join('\n'),
      'utf8',
    )

    let observePrompt = ''
    const observeRunSpy = vi.fn(async (input: string) => {
      observePrompt = input
      // Simulate social_send_message tool already executed during this turn under observeMode
      const toolStore = new LivingStore(observeSqlite)
      const inbound = toolStore.getConversationScope('sess-obs-1')!.inboundId!
      const now = Date.now()
      toolStore.replies.prepare(inbound, {
        payload: { text: '工具里已经发了' },
        rhythm: { mode: 'instant', allowMultiMessage: false, typingEnabled: false,
          interMessageMinSeconds: 0, interMessageMaxSeconds: 0 },
        pace: 'natural',
      }, now)
      toolStore.recordObservedReply(inbound, now, {
        platform: 'qq', umo: 'qq:private:10086', direction: 'outbound', senderId: 'self',
        content: '[OBSERVE] 工具里已经发了',
      })
      toolStore.close()
      return {
        sessionId: 'sess-obs-1',
        finalResponse: '工具里已经发了',
        finishReason: 'stop',
        events: [],
        notifications: [],
      }
    })
    const observeHarness = {
      start: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      resumeSession: vi.fn(async (id: string) => ({ id, run: observeRunSpy })),
      session: vi.fn((id?: string) => ({ id: id ?? 'sess-obs-1', run: observeRunSpy })),
    } as unknown as DeepSeekHarness

    const observeDaemon = new CompanionDaemon({
      configPath: observeConfig,
      harnessFactory: () => observeHarness,
      sleep: async () => undefined,
    })
    try {
      await observeDaemon.start()
      await observeDaemon.handleInboundEvent({
        platform: 'qq',
        umo: 'qq:private:10086',
        senderId: '10086',
        text: '测试一下防重',
        imageUrls: ['https://img.example/no-vision.jpg'],
        receivedAt: new Date().toISOString(),
      })

      expect(observeRunSpy).toHaveBeenCalledTimes(1)
      expect(observePrompt).toContain('当前未开启视觉识别')
      const checkObs = new LivingStore(observeSqlite)
      const outbound = checkObs
        .listRecentMessages(10, 'qq')
        .filter((m) => m.direction === 'outbound')
      expect(outbound).toHaveLength(1)
      checkObs.close()
    } finally {
      await observeDaemon.stop()
    }
  })

  it('enforces daily wakeup cap, runs quiet-hour memory consolidation once per day, and prevents duplicate promise claims', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-daemon-p1-'))
    const personaFile = path.join(tmpDir, 'persona.yaml')
    const configFile = path.join(tmpDir, 'config.yaml')
    const sqlitePath = path.join(tmpDir, 'daemon-p1.sqlite')
    fs.copyFileSync(path.resolve('persona.example.yaml'), personaFile)

    const now = new Date()
    const localHourNow = (now.getUTCHours() + 8) % 24
    const awakeStart = (localHourNow + 2) % 24
    const awakeEnd = (localHourNow + 4) % 24

    fs.writeFileSync(
      configFile,
      [
        'persona:',
        `  file: "${personaFile}"`,
        'storage:',
        `  sqlitePath: "${sqlitePath}"`,
        `  browserProfilesDir: "${path.join(tmpDir, 'profiles')}"`,
        'owner:',
        '  name: "主人"',
        '  channels:',
        '    qq: "10086"',
        'platforms:',
        '  qq:',
        '    enabled: true',
        '    onebotWsUrl: ""',
        '    onebotHttpUrl: "http://127.0.0.1:3999"',
        '    enableQzoneBrowser: false',
        '  bilibili:',
        '    enabled: false',
        '  douyin:',
        '    enabled: false',
        'proactive:',
        '  enabled: true',
        '  timezoneOffset: 8',
        `  quietHours: [${awakeStart}, ${awakeEnd}]`,
        'outbox:',
        '  observeMode: false',
        '  dailyLimits:',
        '    maxDailyAutonomousWakes: 1',
      ].join('\n'),
      'utf8',
    )

    let sessCounter = 0
    const runs: Array<{ id: string; input: string }> = []
    const makeSess = (id?: string) => {
      const sid = id ?? `p1-sess-${++sessCounter}`
      return {
        id: sid,
        run: vi.fn(async (input: string) => {
          runs.push({ id: sid, input })
          return {
            sessionId: sid,
            finalResponse: 'ok',
            finishReason: 'stop',
            events: [],
            notifications: [],
          }
        }),
      }
    }
    const fakeHarness = {
      start: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      resumeSession: vi.fn(async (id: string) => makeSess(id)),
      session: vi.fn((id?: string) => makeSess(id)),
    } as unknown as DeepSeekHarness

    const decisionMock = {
      evaluateInboundTone: vi.fn(async () => 'casual'),
      evaluateWakeup: vi.fn(async (input: { duePromisesCount: number }) => ({
        shouldWakeLlm: true,
        impulse: input.duePromisesCount > 0 ? ('fulfill_promise' as const) : ('roam_bilibili' as const),
        emotionalTone: 'bored' as const,
        targetPlatform: input.duePromisesCount > 0 ? ('qq' as const) : ('bilibili' as const),
        confidence: 0.9,
        source: 'laya' as const,
        editedContextPrompt: '去逛逛B站',
      })),
    } as unknown as DecisionEngine

    const daemon = new CompanionDaemon({
      configPath: configFile,
      harnessFactory: () => fakeHarness,
      decisionEngine: decisionMock,
      sleep: async () => undefined,
    })

    try {
      await daemon.start()
      // 1. Atomic promise claim: consecutive heartbeats only trigger due promise ONCE
      const preStore = new LivingStore(sqlitePath)
      preStore.createPromise({
        content: '提醒喝水',
        dueAt: new Date(now.getTime() - 60_000).toISOString(),
        preferredPlatform: 'qq',
      })
      preStore.recordSocialMessage({
        platform: 'qq',
        umo: 'qq:private:10086',
        direction: 'inbound',
        senderId: '10086',
        content: '今天上班好累啊',
      })
      preStore.close()

      await daemon.runHeartbeat(now)
      expect(runs).toHaveLength(1)
      expect(runs[0]?.input).toContain('提醒喝水')

      // 2. Daily autonomous wake cap = 1: first roam wakes, second roam is blocked by guard
      await daemon.runHeartbeat(new Date(now.getTime() + 1000))
      expect(runs).toHaveLength(2)
      expect(runs[1]?.input).toContain('roam_bilibili')

      await daemon.runHeartbeat(new Date(now.getTime() + 2000))
      expect(runs).toHaveLength(2)

      // 3. Quiet-hour nightly consolidation runs once per local day on roam worker
      await daemon.stop()
      const quietConfig = path.join(tmpDir, 'quiet.yaml')
      const qEnd = (localHourNow + 2) % 24
      fs.writeFileSync(
        quietConfig,
        [
          'persona:',
          `  file: "${personaFile}"`,
          'storage:',
          `  sqlitePath: "${sqlitePath}"`,
          `  browserProfilesDir: "${path.join(tmpDir, 'profiles')}"`,
          'owner:',
          '  name: "主人"',
          '  channels:',
          '    qq: "10086"',
          'platforms:',
          '  qq:',
          '    enabled: false',
          '  bilibili:',
          '    enabled: false',
          '  douyin:',
          '    enabled: false',
          'proactive:',
          '  enabled: false',
          '  timezoneOffset: 8',
          `  quietHours: [${localHourNow}, ${qEnd}]`,
        ].join('\n'),
        'utf8',
      )

      const quietRuns: string[] = []
      const quietHarness = {
        start: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined),
        resumeSession: vi.fn(async (id: string) => ({
          id,
          run: vi.fn(async (input: string) => {
            quietRuns.push(input)
            return {
              sessionId: id,
              finalResponse: '复盘完成',
              finishReason: 'stop',
              events: [],
              notifications: [],
            }
          }),
        })),
        session: vi.fn((id?: string) => ({
          id: id ?? 'quiet-sess',
          run: vi.fn(async (input: string) => {
            quietRuns.push(input)
            return {
              sessionId: id ?? 'quiet-sess',
              finalResponse: '复盘完成',
              finishReason: 'stop',
              events: [],
              notifications: [],
            }
          }),
        })),
      } as unknown as DeepSeekHarness

      const quietDaemon = new CompanionDaemon({
        configPath: quietConfig,
        harnessFactory: () => quietHarness,
        sleep: async () => undefined,
      })
      try {
        await quietDaemon.start()
        await quietDaemon.runHeartbeat(now)
        expect(quietRuns).toHaveLength(1)
        expect(quietRuns[0]).toContain('夜间安静时段记忆复盘')
        expect(quietRuns[0]).toContain('今天上班好累啊')

        // Same day second quiet heartbeat must NOT repeat consolidation
        await quietDaemon.runHeartbeat(now)
        expect(quietRuns).toHaveLength(1)
      } finally {
        await quietDaemon.stop()
      }
    } finally {
      await daemon.stop()
    }
  })
})
