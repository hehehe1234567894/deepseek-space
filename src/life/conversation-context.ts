import { isOwnerInbound, resolveOwnerUmo } from '../platforms/umo.js'
import type { ConversationScope, LivingStore } from '../storage/living-store.js'
import { compileMemoryQuery, MIN_MEMORY_RELEVANCE } from '../storage/memory-search.js'
import type { InboundSocialEvent, OwnerChannelsConfig, PlatformId, SocialMessageRecord } from '../types.js'

const PLATFORM_NAMES: Array<[PlatformId, string]> = [
  ['qq', 'QQ(?:上|里)?'],
  ['bilibili', 'B站(?:上|里)?|哔哩哔哩(?:上|里)?|Bilibili'],
  ['douyin', '抖音(?:上|里)?|Douyin'],
  ['wecom', '企业微信(?:上|里)?|企微(?:上|里)?|WeCom'],
]
const CONTINUATION = /(?:继续(?:聊|说|讲|谈|讨论)|接着(?:聊|说|讲|谈)|接续|续聊|接上|回顾|回忆|说到哪|聊到哪|还记得)/i
const DENIAL = /(?:别(?:再|接|继|回|聊|发|忘|删)|不要|不想|不用|不必|不能|不可以|不再|先不|没让你|没说要|不许|拒绝|停止|取消|暂缓|避免|\bdon['’]t\b|\bdo not\b)/i
const MEMORY_REVISION = /(?:纠正|更正|(?:换|改|更新|修改)成|忘掉|忘了(?:那|这|我)|撤回|删(?:除|掉).{0,12}记|(?:现在|以后|从今往后).{0,12}(?:只|改|不再)|\b(?:forget|correct|replace)\b)/i
const FOLLOW_UP = /^(?:那(?:后来|然后|现在|这|怎么|它|还|再|具体|有|进展)|所以|然后|还有呢|之前的|刚才的|后来|接着|继续|这个|那个|它|具体|再说|有(?:什么)?进展|有结果|做到哪|进[展度]呢|英文名|and then\b|what about that\b)|^(?:那呢|怎么做|怎么样|为什么|why)[\s?？]*$/i
const NEW_TOPIC = /(?:换个话题|说点别的|新开(?:一个)?(?:对话|话题)|重新开始|先不聊|另外(?:一件事|一个问题)|new topic\b|start over\b)/i
const NO_TOPIC = /^(?:[\s\p{P}\p{S}]|嗯|哦|噢|啊|哈|好|呀|耶|行|吧|收到|知道了|谢谢|早安|晚安|ok)*$/iu
const DATA_LIMIT = 280

export function getConversationContext(
  store: LivingStore,
  event: InboundSocialEvent,
  messageId: number,
  channels: OwnerChannelsConfig,
  nowMs: number,
) {
  if (!isOwnerInbound(event, channels)) {
    return { scope: { umo: event.umo }, continuation: null, topic: '', history: [], continuedHistory: [], memories: [] }
  }
  const authoredText = event.authoredText ?? event.text
  const request = authoredText.replace(/```[\s\S]*?(?:```|$)|^\s*>.*$/gm, '').trim()
  const local = store.listConversationMessages(event.umo, 40, messageId)
    .filter((message) => !message.content.startsWith('[OBSERVE]'))
  const recent = local.filter((message) => nowMs - Date.parse(message.createdAt) <= 30 * 60_000)
  const intent = request.replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"\n]*"|`[^`]*`/g, '')
  const denied = DENIAL.test(intent.replace(/(?:现在|以后|从今往后).{0,12}不再/g, ''))
  const memoryRevisionAllowed = !denied && MEMORY_REVISION.test(intent)
  const newTopic = NEW_TOPIC.test(request)
  const followUp = !newTopic && !memoryRevisionAllowed && request.length <= 18 && FOLLOW_UP.test(request)
  const source = !DENIAL.test(intent) && CONTINUATION.test(intent) && PLATFORM_NAMES.find(([platform, name]) =>
    platform !== event.platform && new RegExp(`(?:在|从|之前|上次|昨天|刚才)\\s*(?:${name})|(?:${name})\\s*(?:上|里|那边|那次|的|聊|说|提)`, 'i').test(intent),
  )
  const sourceUmo = source ? resolveOwnerUmo(source[0], channels) : null
  const outboundPlatforms = !DENIAL.test(intent)
    ? PLATFORM_NAMES.filter(([platform, name]) => platform !== event.platform && new RegExp(
        `(?:请|帮我|麻烦你)?(?:在|到|用|通过)\\s*(?:${name})[，, ]*(?:私信|发(?:给我|我|一条|个|个消息|消息|视频|链接)|转发)|(?:给我发|转发|发到)\\s*(?:${name})`, 'i',
      ).test(intent)).map(([platform]) => platform)
    : []
  const scope: ConversationScope = {
    umo: event.umo, memoryRevisionAllowed, outboundPlatforms,
    ...(sourceUmo ? { continuedUmos: [sourceUmo] } : {}),
  }

  const topic = (source ? request.replace(new RegExp(source[1], 'ig'), '') : request)
    .replace(/继续(?:聊|说|讲|谈|讨论)?|接着(?:聊|说|讲|谈)?|接续|续聊|接上|回顾|回忆|还记得|我们|刚才|昨天|之前|上次|提到的|说过的|聊过的|聊的|说的|谈的|提的|话题|说到哪[儿里]?|聊到哪[儿里]?/g, '')
    .replace(NEW_TOPIC, '')
    .replace(/^(?:请|[\s\p{P}]|在|从|关于)+|(?:[\s\p{P}]|吗|吧|呢|那件事|那个项目)+$/gu, '')
    .trim()
  const hasTopic = !NO_TOPIC.test(topic)
  const queries = hasTopic ? [topic] : []
  const previous = store.getConversationContinuation(event.umo)
  const sameTopic = Boolean(previous && hasTopic && compileMemoryQuery(topic)(previous.topic) >= 12)
  const canContinue = previous && !newTopic && !source && !memoryRevisionAllowed && previous.turns < 4 &&
    nowMs - previous.updatedAt <= 30 * 60_000
  if (followUp && !sourceUmo && !queries.some((query) => compileMemoryQuery(query)(previous?.topic ?? '') >= 12)) {
    const previousTopic = recent.findLast((message) =>
      message.direction === 'inbound' && !NO_TOPIC.test(message.content) && !FOLLOW_UP.test(message.content),
    )
    const anchor = (canContinue ? previous.topic : undefined) || previousTopic?.content
    if (anchor) queries.push(anchor)
  }
  const memories = [...new Map(queries.flatMap((query) =>
    store.searchMemories(query.slice(0, DATA_LIMIT), 3, scope).map((memory) => [memory.id, memory] as const),
  )).values()].slice(0, 4).map(({ id, category, content, tags }) => ({
    id, category: category.slice(0, 40), content: content.slice(0, DATA_LIMIT), tags: tags.slice(0, 6).map((tag) => tag.slice(0, 40)),
  }))
  const scoreTopic = compileMemoryQuery(topic)
  const sameAlias = hasTopic && memories.some(({ id, tags }) =>
    previous?.recalledIds.includes(id) && tags.some((tag) => scoreTopic(tag) >= 25),
  )
  const continuation = canContinue && (followUp || sameTopic || sameAlias) ? previous : null

  const selected = hasTopic && !newTopic ? selectRelevant(local, topic, 3) : []
  if (followUp && !sourceUmo) selected.push(...recent.slice(-3))
  const cross = sourceUmo
    ? store.listConversationMessages(sourceUmo, 60).filter((message) => !message.content.startsWith('[OBSERVE]'))
    : []
  const crossContext = hasTopic ? includeReplies(cross, selectRelevant(cross, topic, 3)) : cross.slice(-3)

  const toData = ({ platform, direction, content }: SocialMessageRecord) =>
    ({ platform, direction, content: content.slice(0, DATA_LIMIT) })
  return {
    scope,
    continuation,
    topic: (followUp ? queries.at(-1) : topic)?.slice(0, DATA_LIMIT) ?? '',
    history: [...new Map(selected.map((message) => [message.id, message])).values()]
      .sort((a, b) => a.id - b.id).slice(-4).map(toData),
    continuedHistory: crossContext.map(toData),
    memories,
  }
}

function includeReplies(history: SocialMessageRecord[], matches: SocialMessageRecord[]): SocialMessageRecord[] {
  const ids = new Set(matches.map(({ id }) => id))
  const context = history.filter((message, index) => ids.has(message.id) || (
    message.direction === 'outbound' && history[index - 1]?.direction === 'inbound' && ids.has(history[index - 1]!.id)
  ))
  return context.slice(-5)
}

function selectRelevant(messages: SocialMessageRecord[], query: string, limit: number): SocialMessageRecord[] {
  const scoreQuery = compileMemoryQuery(query)
  return messages.map((message) => ({ message, score: scoreQuery(message.content) }))
    .filter(({ score }) => score >= MIN_MEMORY_RELEVANCE)
    .sort((a, b) => b.score - a.score || b.message.id - a.message.id)
    .slice(0, limit)
    .map(({ message }) => message)
    .sort((a, b) => a.id - b.id)
}
