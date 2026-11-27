export type PlatformId = 'qq' | 'bilibili' | 'douyin' | 'wecom'

export type ChatType = 'private' | 'feed' | 'post'

export type RelationshipStage = 'stranger' | 'acquaintance' | 'familiar' | 'close' | 'deep'

export type RhythmMode = 'instant' | 'natural' | 'slow'

export type MessageDirection = 'inbound' | 'outbound'

export interface DshSettingsConfig {
  deepSeekApiKey?: string
  provider: string
  model: string
  dshHome: string
  cliPath?: string
  permissionMode: 'read-only' | 'workspace-write' | 'danger-full-access'
  onlyBoundSessions: boolean
  boundSessionIds: string[]
}

export interface BrowserConfig {
  executablePath: string
  headless: boolean
  slowMoMs: number
}

export interface OwnerChannelsConfig {
  qq: string
  bilibiliUid: string
  douyinName: string
  douyinUid: string
  wecomUserId?: string
}

export interface QQPlatformConfig {
  enabled: boolean
  mode: 'onebot_v11' | 'official_v2'
  onebotWsUrl: string
  onebotHttpUrl: string
  onebotAccessToken: string
  onebotReverseWsHost?: string
  onebotReverseWsPort?: number
  onebotReverseWsPath?: string
  officialAppId: string
  officialClientSecret: string
  officialApiBase: string
  officialWebhookHost?: string
  officialWebhookPort?: number
  officialWebhookPath?: string
  enableQzoneBrowser: boolean
}

export interface WeComPlatformConfig {
  enabled: boolean
  corpId: string
  agentId: string
  corpSecret: string
  token: string
  encodingAesKey: string
  webhookHost: string
  webhookPort: number
  webhookPath: string
  apiBase: string
}

export interface BilibiliPlatformConfig {
  enabled: boolean
  sessdata: string
  biliJct: string
  dedeUserId: string
  defaultInterests: string[]
  pollInboundSeconds?: number
}

export interface DouyinPlatformConfig {
  enabled: boolean
  defaultInterests: string[]
  pollInboundMinutes?: number
}

export interface RhythmConfig {
  mode: RhythmMode
  allowMultiMessage: boolean
  typingEnabled: boolean
  interMessageMinSeconds: number
  interMessageMaxSeconds: number
  inboundDebounceMs?: number
  firstReplyMaxMs?: number
  decisionTimeoutMs?: number
}

export interface ProactiveConfig {
  enabled: boolean
  timezoneOffset: number
  quietHours: [number, number]
  minContactIntervalMinutes: number
  roamIntervalMinutes: number
  heartbeatTickMinutes: number
}

export interface System1Config {
  provider: 'laya' | 'jev' | 'heuristic'
  baseUrl: string
  endpointPath: string
  apiKey: string
  timeoutMs: number
  fallbackToHeuristic: boolean
}

export interface DailySafetyLimitsConfig {
  maxPublicCommentsPerDay: number
  maxPublicPostsPerDay: number
  maxLikesPerDay: number
  maxDailyAutonomousWakes?: number
}

export interface OutboxConfig {
  observeMode: boolean
  dailyLimits: DailySafetyLimitsConfig
}

export interface VisionConfig {
  enabled: boolean
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs: number
  maxImagesPerTurn: number
}

export interface SpeechConfig {
  provider: 'deepseek' | 'openai' | 'custom'
  enabled: boolean
  replyWithVoice: boolean
  baseUrl: string
  apiKey: string
  transcriptionModel: string
  synthesisModel: string
  voice: string
}

export interface PersonaOverrides {
  name: string
  role: string
  style: string[]
  coreTraits: string[]
}

export interface WorldContextConfig {
  enabled: boolean
  city: string
  latitude?: number
  longitude?: number
  weatherCacheMinutes: number
  timeoutMs: number
}

export interface DashboardConfig {
  enabled: boolean
  host: string
  port: number
  authToken: string
}

export interface FeaturesConfig {
  proactiveContact: boolean
  autonomousRoam: boolean
  ambientLifeEvents: boolean
  publicPosting: boolean
  publicCommenting: boolean
  memoryConsolidation: boolean
}

export interface AppConfig {
  baseDir: string
  dsh: DshSettingsConfig
  persona: {
    file: string
    overrides?: PersonaOverrides
  }
  storage: {
    sqlitePath: string
    browserProfilesDir: string
  }
  browser: BrowserConfig
  owner: {
    name: string
    channels: OwnerChannelsConfig
  }
  platforms: {
    qq: QQPlatformConfig
    bilibili: BilibiliPlatformConfig
    douyin: DouyinPlatformConfig
    wecom: WeComPlatformConfig
  }
  rhythm: RhythmConfig
  stickers?: Record<string, string>
  stickerLabels?: Record<string, string>
  proactive: ProactiveConfig
  system1: System1Config
  outbox: OutboxConfig
  features: FeaturesConfig
  vision: VisionConfig
  speech?: SpeechConfig
  worldContext: WorldContextConfig
  dashboard: DashboardConfig
}

export interface DailyScheduleSlot {
  startHour: number
  endHour: number
  phase: string
  activity: string
  moodHint: string
}

export interface BackstoryItem {
  id: string
  text: string
  visibility: 'public' | 'hidden'
  revealStage: number
}

export interface SecretItem {
  id: string
  text: string
  revealCondition: string
}

export interface PlatformEtiquette {
  role: string
  tone: string
  suitableFor: string
}

export interface PersonaConfig {
  identity: {
    name: string
    age: string
    gender: string
    role: string
    city: string
    occupation: string
    style: string[]
  }
  coreTraits: string[]
  dailySchedule: DailyScheduleSlot[]
  backstory: BackstoryItem[]
  secrets: SecretItem[]
  platformEtiquette: Record<PlatformId, PlatformEtiquette>
}

export interface MoodState {
  mood: string
  energy: number
  activity: string
  updatedAt: string
}

export interface RelationshipState {
  stage: RelationshipStage
  intimacy: number
  updatedAt: string
}

export interface ProactiveState {
  lastContactAt: string | null
  lastContactByPlatform: Partial<Record<PlatformId, string>>
  lastRoamAt: string | null
  lastRoamPlatform: PlatformId | null
}

export type WakeupImpulse =
  | 'roam_bilibili'
  | 'roam_douyin'
  | 'roam_qzone'
  | 'ambient_life_event'
  | 'contact_owner'
  | 'publish_post'
  | 'write_diary'
  | 'fulfill_promise'
  | 'rest'

export type EmotionalTone =
  | 'calm'
  | 'bored'
  | 'lonely'
  | 'slightly_annoyed'
  | 'excited_to_share'
  | 'sleepy'

export type AmbientEventCategory =
  | 'street_encounter'
  | 'food_coffee'
  | 'work_illustration'
  | 'weather_mood'
  | 'pet_moment'
  | 'random_thought'

export type OwnerMessageTone = 'warm' | 'casual' | 'perfunctory' | 'stressed' | 'playful'

export interface DriveState {
  boredom: number
  loneliness: number
  irritation: number
  shareUrge: number
  energy: number
  lastTickAt: string
  unansweredOutboundSince: string | null
  consecutiveIdleWakes: number
}

export interface ContextOverlay {
  promptText: string
  impulse: WakeupImpulse
  emotionalTone: EmotionalTone
  source: 'laya' | 'jev' | 'heuristic'
  confidence: number
  updatedAt: string
  expiresAt: string
}

export interface MemoryRecord {
  id: number
  category: string
  content: string
  importance: number
  tags: string[]
  createdAt: string
  updatedAt: string
  confirmedAt?: string
  sourceMessageId?: number
  retiredAt?: string
}

export type LifeEventStatus = 'planned' | 'done' | 'skipped'

export interface LifeEventRecord {
  id: string
  kind: string
  platform: PlatformId | 'offline'
  title: string
  summary: string
  status: LifeEventStatus
  reason?: string
  moodImpact: string
  visibility: 'private' | 'public'
  sharedWithOwner: boolean
  createdAt: string
}

export interface RoamHistoryRecord {
  id: number
  platform: PlatformId
  itemId: string
  url: string
  title: string
  author: string
  summary: string
  action: 'viewed' | 'liked' | 'coined' | 'favorited' | 'commented' | 'posted' | 'shared'
  createdAt: string
}

export interface SocialMessageRecord {
  id: number
  platform: PlatformId
  umo: string
  direction: MessageDirection
  senderId: string
  content: string
  media: string[]
  createdAt: string
}

export interface PromiseRecord {
  id: string
  content: string
  dueAt: string
  preferredPlatform: PlatformId
  status: 'pending' | 'fulfilled' | 'cancelled'
  createdAt: string
  fulfilledAt: string | null
}

export interface RoamFeedItem {
  platform: PlatformId
  itemId: string
  url: string
  title: string
  author: string
  summary: string
  transcript?: string
  stats?: {
    views?: number | string
    likes?: number | string
    comments?: number | string
    favorites?: number | string
  }
  topComments?: Array<{ author: string; text: string }>
}

export interface OutboundPayload {
  text: string
  link?: string
  imageUrl?: string
  stickerId?: string
  stickerMedia?: string
  voiceReply?: boolean
  voiceMedia?: string
  requireAcknowledgement?: boolean
  reason?: string
}

export interface InboundSocialEvent {
  platform: PlatformId
  umo: string
  senderId: string
  senderName?: string
  eventKind?: 'message' | 'poke'
  replyToMessageId?: string
  quotedText?: string
  /** Owner-authored text, separate from card titles and media descriptions. */
  authoredText?: string
  text: string
  imageUrls?: string[]
  stickerImageUrls?: string[]
  voiceFileIds?: string[]
  voiceMessage?: boolean
  rawId?: string
  receivedAt: string
}

export type RhythmStep =
  | { kind: 'typing'; delayMs?: number }
  | { kind: 'delay'; delayMs: number }
  | { kind: 'text'; content: string }

export interface WorldContextSnapshot {
  city: string
  weatherText?: string
  temperatureC?: number
  apparentTemperatureC?: number
  weatherCode?: number
  weekdayLabel: string
  isWeekend: boolean
  lunarDate: string
  holidayName?: string
  summaryText: string
  fetchedAt: string
}

export interface DecisionLogRecord {
  id: number
  kind: 'wakeup' | 'consolidation' | 'alert' | 'guard'
  source: string
  shouldWake: boolean
  impulse: string
  tone: string
  summary: string
  drives: Partial<DriveState>
  createdAt: string
}

export interface RuntimeOverrides {
  observeMode?: boolean
  features?: Partial<FeaturesConfig>
  onlyBoundSessions?: boolean
  boundSessionIds?: string[]
  updatedAt?: string
}

export interface HealthAlert {
  platform: PlatformId
  code: string
  message: string
  at: string
}
