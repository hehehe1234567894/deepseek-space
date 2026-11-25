import type { RhythmConfig, RhythmStep } from '../types.js'

const URL_OR_CODE_PATTERN = /https?:\/\/\S+|`[^`]+`/

function splitLongClause(sentence: string, maxBubbleChars = 42): string[] {
  if (sentence.length <= maxBubbleChars || URL_OR_CODE_PATTERN.test(sentence)) {
    return [sentence]
  }
  const clauses = sentence
    .split(/(?<=[，；,;])\s*/)
    .map((c) => c.trim())
    .filter(Boolean)
  if (clauses.length <= 1) return [sentence]

  const result: string[] = []
  let current = ''
  for (const clause of clauses) {
    if (!current) {
      current = clause
    } else if (current.length + clause.length <= 36) {
      current += clause
    } else {
      result.push(current)
      current = clause
    }
  }
  if (current) result.push(current)
  return result
}

/**
 * Splits a conversational reply into short, human-like chat bubbles
 * while preserving URLs and code spans intact.
 */
export function chunkIntoMessages(text: string, maxChunks = 4): string[] {
  const cleaned = text.trim()
  if (!cleaned) return []
  if (maxChunks <= 1) return [cleaned]

  // Preserve code blocks as single messages
  if (cleaned.includes('```')) {
    return [cleaned]
  }

  // First split by explicit bubble markers (`|||`) or newlines
  const rawSegments = cleaned
    .split(/\s*\|\|\|\s*|\n+/)
    .map((line) => line.trim())
    .filter(Boolean)

  const candidates: string[] = []
  for (const seg of rawSegments) {
    if (seg.length <= 28 || URL_OR_CODE_PATTERN.test(seg)) {
      candidates.push(seg)
      continue
    }
    const sentences = seg
      .split(/(?<=[。！？!?…~～])\s*/)
      .map((p) => p.trim())
      .filter(Boolean)
    for (const sentence of sentences) {
      candidates.push(...splitLongClause(sentence, 42))
    }
  }

  if (candidates.length <= 1) return [cleaned.replace(/\s*\|\|\|\s*/g, '\n')]
  if (candidates.length <= maxChunks) return candidates

  const merged = candidates.slice(0, maxChunks - 1)
  merged.push(candidates.slice(maxChunks - 1).join(' '))
  return merged
}

export function planDeliverySteps(
  text: string,
  config: RhythmConfig,
  random: () => number = Math.random,
): RhythmStep[] {
  const normalizedSingle = text.replace(/\s*\|\|\|\s*/g, '\n').trim()
  const chunks = config.allowMultiMessage
    ? chunkIntoMessages(text, 4)
    : [normalizedSingle].filter(Boolean)
  if (chunks.length === 0) return []

  const initialDelayMs =
    config.mode === 'instant'
      ? 120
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
      const nextChunk = chunks[i + 1] ?? ''
      const gap =
        config.mode === 'instant'
          ? 120
          : Math.min(
              maxGapMs,
              Math.max(minGapMs, Math.round(nextChunk.length * 110 + random() * 1_200)),
            )
      steps.push({ kind: 'delay', delayMs: gap })
    }
  }

  return steps
}
