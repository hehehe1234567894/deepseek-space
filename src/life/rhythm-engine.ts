import type { RhythmConfig, RhythmStep } from '../types.js'

const URL_OR_CODE_PATTERN = /https?:\/\/\S+|`[^`]+`/g

/**
 * Splits a conversational reply into 1-3 short, human-like chat bubbles
 * while preserving URLs and inline code spans intact.
 */
export function chunkIntoMessages(text: string, maxChunks = 3): string[] {
  const cleaned = text.trim()
  if (!cleaned) return []
  if (maxChunks <= 1) return [cleaned]

  // Preserve code blocks as single messages
  if (cleaned.includes('```')) {
    return [cleaned]
  }

  // First split by explicit blank lines / newlines
  const rawLines = cleaned
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)

  const candidates: string[] = []
  for (const line of rawLines) {
    if (line.length <= 42 || URL_OR_CODE_PATTERN.test(line)) {
      candidates.push(line)
      continue
    }
    // Split long prose at Chinese/English sentence boundaries outside URLs
    const parts = line
      .split(/(?<=[。！？!?])\s*/)
      .map((p) => p.trim())
      .filter(Boolean)
    candidates.push(...parts)
  }

  if (candidates.length <= 1) return [cleaned]
  if (candidates.length <= maxChunks) return candidates

  // Merge tail chunks so we never exceed maxChunks
  const merged = candidates.slice(0, maxChunks - 1)
  merged.push(candidates.slice(maxChunks - 1).join(' '))
  return merged
}

export function planDeliverySteps(
  text: string,
  config: RhythmConfig,
  random: () => number = Math.random,
): RhythmStep[] {
  const chunks = config.allowMultiMessage ? chunkIntoMessages(text, 3) : [text.trim()].filter(Boolean)
  if (chunks.length === 0) return []

  const initialDelayMs =
    config.mode === 'instant'
      ? 150
      : config.mode === 'slow'
        ? 2_200
        : 650

  const minGapMs = Math.max(1, config.interMessageMinSeconds) * 1_000
  const maxGapMs = Math.max(minGapMs, config.interMessageMaxSeconds * 1_000)

  const steps: RhythmStep[] = []
  if (config.typingEnabled && config.mode !== 'instant') {
    steps.push({ kind: 'typing' })
  }
  steps.push({ kind: 'delay', delayMs: initialDelayMs })

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!
    steps.push({ kind: 'text', content: chunk })
    if (i < chunks.length - 1) {
      if (config.typingEnabled && config.mode !== 'instant') {
        steps.push({ kind: 'typing' })
      }
      const gap =
        config.mode === 'instant'
          ? 150
          : Math.round(minGapMs + random() * (maxGapMs - minGapMs))
      steps.push({ kind: 'delay', delayMs: gap })
    }
  }

  return steps
}
