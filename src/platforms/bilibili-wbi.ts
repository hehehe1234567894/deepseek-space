import { createHash } from 'node:crypto'

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
] as const

const CHR_FILTER = /[!'()*]/g

export interface WbiKeys {
  imgKey: string
  subKey: string
  fetchedAtMs: number
}

export function mixWbiKey(orig: string): string {
  return MIXIN_KEY_ENC_TAB.map((n) => orig[n] ?? '')
    .join('')
    .slice(0, 32)
}

export function extractKeyFromUrl(url: string): string {
  const filePart = url.slice(url.lastIndexOf('/') + 1)
  const dotIdx = filePart.indexOf('.')
  return dotIdx > 0 ? filePart.slice(0, dotIdx) : filePart
}

export function signWbiParams(
  params: Record<string, string | number>,
  imgKey: string,
  subKey: string,
  wtsSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const mixinKey = mixWbiKey(imgKey + subKey)
  const enriched: Record<string, string> = {}
  for (const [k, v] of Object.entries(params)) {
    enriched[k] = String(v).replace(CHR_FILTER, '')
  }
  enriched.wts = String(wtsSeconds)

  const sortedQuery = Object.keys(enriched)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(enriched[key]!)}`)
    .join('&')

  const wRid = createHash('md5')
    .update(sortedQuery + mixinKey)
    .digest('hex')

  return `${sortedQuery}&w_rid=${wRid}`
}

export class WbiKeyCache {
  private cached: WbiKeys | null = null
  private readonly ttlMs: number

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    ttlMs = 30 * 60_000,
  ) {
    this.ttlMs = ttlMs
  }

  async getKeys(headers: Record<string, string>): Promise<WbiKeys | null> {
    const now = Date.now()
    if (this.cached && now - this.cached.fetchedAtMs < this.ttlMs) {
      return this.cached
    }

    try {
      const res = await this.fetchFn('https://api.bilibili.com/x/web-interface/nav', { headers })
      if (!res.ok) return null
      const json = (await res.json()) as {
        data?: { wbi_img?: { img_url?: string; sub_url?: string } }
      }
      const imgUrl = json.data?.wbi_img?.img_url
      const subUrl = json.data?.wbi_img?.sub_url
      if (!imgUrl || !subUrl) return null

      const keys: WbiKeys = {
        imgKey: extractKeyFromUrl(imgUrl),
        subKey: extractKeyFromUrl(subUrl),
        fetchedAtMs: now,
      }
      this.cached = keys
      return keys
    } catch {
      return null
    }
  }
}
