import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'

const LOCAL_IMAGE_LIMIT = 2 * 1024 * 1024

export async function resolveStickerMedia(source: string): Promise<string | undefined> {
  if (source.startsWith('https://')) return source
  if (!path.isAbsolute(source) || !/\.(?:png|gif|jpe?g|webp)$/i.test(source)) return undefined
  try {
    const file = await open(source, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size === 0 || stat.size > LOCAL_IMAGE_LIMIT) return undefined
      const bytes = Buffer.alloc(stat.size)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
      return bytesRead === bytes.length ? `base64://${bytes.toString('base64')}` : undefined
    } finally {
      await file.close()
    }
  } catch {
    return undefined
  }
}
