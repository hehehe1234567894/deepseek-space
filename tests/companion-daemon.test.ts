import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { CompanionDaemon } from '../src/daemon/companion-daemon.js'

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
      finalResponse: '第一条回你。\n第二条告诉你！',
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
})
