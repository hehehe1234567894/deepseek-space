import type { SpeechConfig } from '../types.js'

export const MAX_VOICE_BYTES = 8 * 1024 * 1024

export function isWav(bytes: Uint8Array): boolean {
  return bytes.length >= 44 && Buffer.from(bytes.subarray(0, 4)).toString() === 'RIFF' &&
    Buffer.from(bytes.subarray(8, 12)).toString() === 'WAVE'
}

export async function readLimitedResponse(response: Response, limit: number): Promise<Buffer | undefined> {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, length)
      length += value.length
      if (length > limit) {
        await reader.cancel()
        return undefined
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

export class SpeechService {
  constructor(private readonly config?: SpeechConfig, private readonly fetchFn: typeof fetch = fetch) {}

  private async request(endpoint: string, init: RequestInit, maxBytes: number): Promise<Buffer | undefined> {
    const config = this.config
    if (!config?.enabled || (!config.apiKey && config.provider !== 'custom')) return undefined
    try {
      const url = new URL(config.baseUrl)
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      if (url.username || url.password || url.search || url.hash ||
          (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) return undefined
      url.pathname = url.pathname.replace(/\/+$/, '') + endpoint
      const headers = new Headers(init.headers)
      if (config.apiKey) headers.set('authorization', 'Bearer ' + config.apiKey)
      const response = await this.fetchFn(url, {
        ...init, method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(12_000),
      })
      return await readLimitedResponse(response, maxBytes)
    } catch {
      return undefined
    }
  }

  async transcribe(bytes: Uint8Array): Promise<string | undefined> {
    const config = this.config
    if (!config?.enabled || bytes.length > MAX_VOICE_BYTES || !isWav(bytes)) return undefined
    const form = new FormData()
    form.append('file', new Blob([Uint8Array.from(bytes)], { type: 'audio/wav' }), 'voice.wav')
    const deepseek = config.provider === 'deepseek'
    if (!deepseek) form.append('model', config.transcriptionModel)
    const response = await this.request(deepseek ? '/tools/asr' : '/audio/transcriptions', { body: form }, 128 * 1024)
    if (!response) return undefined
    try {
      const { text } = JSON.parse(response.toString()) as { text?: unknown }
      return typeof text === 'string' ? text.trim().slice(0, 2_000) || undefined : undefined
    } catch {
      return undefined
    }
  }

  async synthesize(text: string): Promise<string | undefined> {
    const config = this.config
    if (!config?.enabled || !text.trim() || text.length > 1_200) return undefined
    const deepseek = config.provider === 'deepseek'
    const response = await this.request(deepseek ? '/tools/tts' : '/audio/speech', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(deepseek
        ? { text, voice_id: config.voice, format: 'wav' }
        : { input: text, voice: config.voice, model: config.synthesisModel, response_format: 'wav' }),
    }, MAX_VOICE_BYTES)
    return response && isWav(response) ? 'base64://' + response.toString('base64') : undefined
  }
}
