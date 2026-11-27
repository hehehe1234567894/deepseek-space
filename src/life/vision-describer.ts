import { createLogger } from '../logger.js'
import type { VisionConfig } from '../types.js'

const logger = createLogger('vision-describer')

export interface ImageDescriptionResult {
  url: string
  description: string | null
}

/**
 * Optional OpenAI-compatible vision client that turns inbound images/stickers
 * into concise Chinese descriptions when configured.
 */
export class VisionDescriber {
  private readonly fetchFn: typeof fetch

  constructor(
    private readonly config: VisionConfig,
    fetchFn?: typeof fetch,
  ) {
    this.fetchFn = fetchFn ?? fetch
  }

  isEnabled(): boolean {
    return Boolean(
      this.config.enabled &&
        this.config.baseUrl.trim().length > 0 &&
        this.config.model.trim().length > 0,
    )
  }

  async describeImages(imageUrls: string[]): Promise<ImageDescriptionResult[]> {
    const uniqueUrls = Array.from(new Set(imageUrls.map((u) => u.trim()).filter(Boolean)))
    const limited = uniqueUrls.slice(0, Math.max(1, this.config.maxImagesPerTurn))
    if (limited.length === 0) return []

    if (!this.isEnabled()) {
      return limited.map((url) => ({ url, description: null }))
    }

    const results: ImageDescriptionResult[] = []
    for (const url of limited) {
      const description = await this.describeSingleImage(url)
      results.push({ url, description })
    }
    return results
  }

  private async describeSingleImage(url: string): Promise<string | null> {
    const rawBase = this.config.baseUrl.trim().replace(/\/$/, '')
    const endpoint = rawBase.endsWith('/chat/completions')
      ? rawBase
      : `${rawBase}/chat/completions`

    const headers: Record<string, string> = {
      'content-type': 'application/json',
    }
    if (this.config.apiKey.trim()) {
      headers.authorization = `Bearer ${this.config.apiKey.trim()}`
    }

    try {
      const res = await this.fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.config.model.trim(),
          max_tokens: 180,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: '请用简洁自然的中文（不超过100字）客观描述这张图片或表情包的主要画面、文字情绪与重点细节，方便聊天伙伴理解语境。',
                },
                {
                  type: 'image_url',
                  image_url: { url },
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      })

      if (!res.ok) {
        logger.warn(`Vision endpoint returned HTTP ${res.status}`, { url })
        return null
      }

      const json = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: string | Array<{ type?: string; text?: string }>
          }
        }>
      }
      const rawContent = json.choices?.[0]?.message?.content
      const text = extractVisionText(rawContent)
      return text ? text.slice(0, 160) : null
    } catch (err) {
      logger.warn('Vision image description failed', err)
      return null
    }
  }
}

function extractVisionText(
  content: string | Array<{ type?: string; text?: string }> | undefined,
): string {
  if (typeof content === 'string') {
    return content.replace(/\s+/g, ' ').trim()
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  }
  return ''
}
