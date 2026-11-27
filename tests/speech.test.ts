import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { SpeechService } from '../src/life/speech.js'
import { QQAdapter } from '../src/platforms/qq-adapter.js'
import { SocialHub } from '../src/platforms/social-hub.js'
import { LivingStore } from '../src/storage/living-store.js'
import { createTestConfig } from './fixtures.js'

describe('QQ voice delivery', () => {
  it('transcribes a OneBot voice with DeepSeek and delivers speech or falls back to text', async () => {
    const wav = new Uint8Array(48)
    wav.set(Buffer.from('RIFF'), 0)
    wav.set(Buffer.from('WAVE'), 8)
    const base64 = Buffer.from(wav).toString('base64')
    const config = createTestConfig(os.tmpdir())
    config.platforms.qq.mode = 'onebot_v11'
    config.platforms.qq.onebotHttpUrl = 'http://127.0.0.1:3000'
    config.outbox.observeMode = false
    config.speech = {
      enabled: true, replyWithVoice: true, provider: 'deepseek', voice: 'stella',
      baseUrl: 'https://api.deepseek.com/v1', apiKey: 'synthetic-key',
      transcriptionModel: '', synthesisModel: '',
    }
    const delivered: unknown[] = []
    let canSynthesize = true
    const mockFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/get_record') {
        expect(JSON.parse(String(init?.body))).toEqual({ file: 'voice-id', out_format: 'wav' })
        return Response.json({ status: 'ok', retcode: 0, data: { base64 } })
      }
      if (url.pathname === '/v1/tools/asr') {
        expect(init?.body).toBeInstanceOf(FormData)
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-key')
        return Response.json({ text: '听懂了' })
      }
      if (url.pathname === '/v1/tools/tts') {
        expect(JSON.parse(String(init?.body))).toMatchObject({ text: '这是一条回复', voice_id: 'stella', format: 'wav' })
        return canSynthesize ? new Response(wav) : new Response(null, { status: 503 })
      }
      if (url.pathname === '/send_private_msg') {
        delivered.push(JSON.parse(String(init?.body)).message)
        return Response.json({ status: 'ok', retcode: 0, data: { message_id: 1 } })
      }
      throw new Error('Unexpected mock speech request')
    }) as typeof fetch
    vi.stubGlobal('fetch', mockFetch)
    const store = new LivingStore(':memory:')
    try {
      const adapter = new QQAdapter(config, { fetchFn: mockFetch })
      const hub = new SocialHub(config, store)
      hub.register(adapter)
      const voice = await adapter.readVoice('voice-id')
      expect(voice).toBeDefined()
      expect(await new SpeechService(config.speech, mockFetch).transcribe(voice!)).toBe('听懂了')
      expect(await adapter.readVoice('../private-file')).toBeUndefined()
      expect((await hub.sendToOwner('qq', { text: '这是一条回复', voiceReply: true }, undefined, { skipRhythm: true })).ok).toBe(true)
      canSynthesize = false
      expect((await hub.sendToOwner('qq', { text: '这是一条回复', voiceReply: true }, undefined, { skipRhythm: true })).ok).toBe(true)
      expect(delivered).toEqual([[{ type: 'record', data: { file: 'base64://' + base64 } }], '这是一条回复'])
    } finally {
      store.close()
      vi.unstubAllGlobals()
    }
  })
})
