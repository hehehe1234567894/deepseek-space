import type { RhythmConfig, RhythmStep } from '../types.js'

const PROTECTED_PARAGRAPH = /https?:\/\/\S+|\]\(|`+|^\s*(?:>|[-*+]\s|\d+[.)]\s)/m
const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const SHORT_REPLY_CHARS = 42
export type ReplyPace = 'quick' | 'natural' | 'considered'

export function normalizeDeliveryText(text: string): string {
  const cleaned = text.trim()
  if (cleaned.split('\n').some((line) => FENCE.test(line))) return cleaned
  return cleaned.split('\n').map((line) =>
    PROTECTED_PARAGRAPH.test(line) ? line : line.replace(/[ \t]*\|\|\|[ \t]*/g, '\n'),
  ).join('\n')
}

/** Split at conversational boundaries, keeping Markdown blocks and links intact. */
export function chunkIntoMessages(text: string, maxChunks = 4): string[] {
  const cleaned = text.trim()
  if (!cleaned) return []
  if (maxChunks <= 1) return [normalizeDeliveryText(cleaned)]

  const paragraphs: Array<{ text: string; atomic: boolean }> = []
  let lines: string[] = []
  let fence = ''
  const flush = (atomic = false) => {
    if (lines.length) paragraphs.push({ text: lines.join('\n'), atomic })
    lines = []
  }
  for (const line of cleaned.split('\n')) {
    const marker = line.match(FENCE)?.[1]
    if (fence) {
      lines.push(line)
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
        flush(true)
        fence = ''
      }
    } else if (marker) {
      flush()
      fence = marker
      lines.push(line)
    } else if (!line.trim()) {
      flush()
    } else {
      lines.push(line)
    }
  }
  flush(Boolean(fence))

  const chunks = paragraphs.flatMap(({ text: paragraph, atomic }) => {
    if (atomic || PROTECTED_PARAGRAPH.test(paragraph)) return [paragraph]
    if (paragraph.includes('|||')) return paragraph.split(/\s*\|\|\|\s*/).filter(Boolean)
    if (cleaned.length <= SHORT_REPLY_CHARS) return [paragraph]
    const parts = paragraph.split(/\n+|(?<=\.)\s+|(?<=[。！？!?；;])\s*/).filter(Boolean)
    return parts.flatMap((part) => part.length > 42
      ? part.split(/(?<=[，,])\s*/).filter(Boolean)
      : [part])
  })
  if (cleaned.length <= SHORT_REPLY_CHARS && !cleaned.includes('|||') && !paragraphs.some(({ atomic }) => atomic)) {
    return [cleaned]
  }

  const visible = chunks.map((chunk) => chunk.trim()).filter(Boolean)
  if (visible.length <= maxChunks) return visible
  return [...visible.slice(0, maxChunks - 1), visible.slice(maxChunks - 1).join('\n\n')]
}

export function planDeliverySteps(
  text: string,
  config: RhythmConfig,
  random: () => number = Math.random,
  timing?: { elapsedMs: number; pace?: ReplyPace },
): RhythmStep[] {
  const chunks = config.allowMultiMessage ? chunkIntoMessages(text) : [normalizeDeliveryText(text)].filter(Boolean)
  if (!chunks.length) return []

  const pace = timing?.pace ?? 'natural'
  const instant = config.mode === 'instant'
  const firstTargetMs = instant ? 0 : config.mode === 'slow' ? 2200 :
    { quick: 500, natural: 950, considered: 1800 }[pace] + Math.round(random() * 200)
  const initialDelayMs = Math.max(0, Math.min(firstTargetMs, config.firstReplyMaxMs ?? 2600) - (timing?.elapsedMs ?? 0))
  const minGapMs = Math.min(4000, Math.max(0, config.interMessageMinSeconds * 1000))
  const maxGapMs = Math.min(4000, Math.max(minGapMs, config.interMessageMaxSeconds * 1000))
  const gapFactor = { quick: 0.7, natural: 1, considered: 1.25 }[pace]

  const steps: RhythmStep[] = []
  for (const [index, content] of chunks.entries()) {
    const delayMs = index === 0 ? initialDelayMs :
      instant ? Math.min(120, maxGapMs) : Math.min(maxGapMs, Math.max(minGapMs,
        Math.round((350 + content.length * 35 + random() * 240) * gapFactor),
      ))
    if (delayMs > 0) {
      if (config.typingEnabled && !instant) steps.push({ kind: 'typing' })
      steps.push({ kind: 'delay', delayMs })
    }
    steps.push({ kind: 'text', content })
  }
  return steps
}
