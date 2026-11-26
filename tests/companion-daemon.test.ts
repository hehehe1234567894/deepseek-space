import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { CompanionDaemon } from '../src/daemon/companion-daemon.js'
import { DecisionEngine } from '../src/life/decision-engine.js'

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
})
