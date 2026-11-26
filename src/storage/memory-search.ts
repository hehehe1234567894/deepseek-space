export const MIN_MEMORY_RELEVANCE = 7

const WORDS = new Intl.Segmenter('zh', { granularity: 'word' })
const HANS = /\p{Script=Han}+/gu
const LATIN = /[a-z0-9]+/g
const COMMON = new Set([
  '项目', '之前', '刚才', '昨天', '今天', '上次', '那个', '这个', '事情', '然后', '继续', '接着',
  '我们', '你们', '他们', '什么', '怎么', '怎么样', '记得', '提到', '聊过', '一下', '还是', '现在',
  '那件', '可不可以', '告诉', '帮我', '好呀', '谢谢', 'the', 'and', 'what', 'with', 'this', 'that',
  'about', 'project', 'please', 'tell', 'from',
])

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim()
}

function isOneEditAway(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left]
  let index = 0
  while (index < shorter.length && shorter[index] === longer[index]) index++
  if (shorter.length !== longer.length) return shorter.slice(index) === longer.slice(index + 1)
  return left.slice(index + 1) === right.slice(index + 1) ||
    (left[index] === right[index + 1] && left[index + 1] === right[index] && left.slice(index + 2) === right.slice(index + 2))
}

export function compileMemoryQuery(query: string): (value: string) => number {
  const normalized = normalize(query).slice(0, 320)
  const hanRuns = normalized.match(HANS) ?? []
  const latinWords = [...new Set(normalized.match(LATIN) ?? [])]
    .filter((word) => word.length >= 2 && !COMMON.has(word))
  const hanWords = [...new Set([...WORDS.segment(normalized)]
    .map(({ segment }) => segment)
    .filter((word) => /^\p{Script=Han}{2,}$/u.test(word) && !COMMON.has(word)))]
  const bigrams = new Set(hanRuns.flatMap((run) => {
    const informative = run.replace(/的|了|吗|呢|吧|啊|呀/g, ' ')
    const pairs = []
    for (let i = 0; i < informative.length - 1; i++) {
      const pair = informative.slice(i, i + 2)
      if (!pair.includes(' ') && !COMMON.has(pair)) pairs.push(pair)
    }
    return pairs
  }))
  const hanTypos = [...new Set([...hanWords, ...hanRuns])]
    .filter((word) => word.length >= 3 && word.length <= 8 && !COMMON.has(word))
  const compactAlias = normalized.replace(/[\s_-]+/g, '')

  return (value: string) => {
    const text = normalize(value).slice(0, 2400)
    if (!text) return 0
    if (compactAlias.length >= 2 && !COMMON.has(compactAlias) &&
        text.replace(/[\s_-]+/g, '') === compactAlias &&
        /[a-z0-9]|\p{Script=Han}/u.test(compactAlias)) return 28

    const targetWords = new Set(text.match(LATIN) ?? [])
    const exactLatin = latinWords.filter((word) => targetWords.has(word))
    const exactHan = hanWords.filter((word) => text.includes(word))
    const matchedPairs = [...bigrams].filter((pair) => text.includes(pair)).length
    const exactHanRun = hanRuns.find((word) => word.length >= 2 && !COMMON.has(word) && text.includes(word))
    const exactScore = exactLatin.length * 10 + exactHan.length * 8 +
      (exactHanRun ? 12 : 0) + (matchedPairs >= 2 ? Math.min(18, matchedPairs * 4) : 0)
    if (exactScore >= MIN_MEMORY_RELEVANCE) return exactScore

    for (const word of latinWords) {
      if (word.length >= 5 && /[a-z]/.test(word) &&
          [...targetWords].some((candidate) => isOneEditAway(word, candidate))) return MIN_MEMORY_RELEVANCE
    }
    const targetHanRuns = text.match(HANS) ?? []
    for (const word of hanTypos) {
      for (const run of targetHanRuns) {
        for (let start = 0; start <= run.length - word.length + 1; start++) {
          const candidate = run.slice(start, start + word.length)
          if (word.length === 3 && new Set([...word].filter((char) => candidate.includes(char))).size < 2) continue
          if ([candidate, candidate.slice(0, -1), run.slice(start, start + word.length + 1)]
            .some((window) => isOneEditAway(word, window))) return MIN_MEMORY_RELEVANCE
        }
      }
    }
    return exactScore
  }
}
