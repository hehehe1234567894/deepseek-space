import type {
  InboundSocialEvent,
  OutboundPayload,
  PlatformId,
  RoamFeedItem,
} from '../types.js'

export interface PlatformMeta {
  id: PlatformId
  displayName: string
  supportsDirectMessage: boolean
  supportsStickers?: boolean
  supportsVoice?: boolean
  supportsPublicPost: boolean
  supportsRoam: boolean
}

export interface SendMessageResult {
  ok: boolean
  platform: PlatformId
  umo: string
  status?: 'sent' | 'observed' | 'login_required' | 'challenge_detected' | 'not_configured' | 'error'
  messageId?: string
  certainty?: 'not_sent' | 'unknown'
  error?: string
}

export interface PublishPostResult {
  ok: boolean
  platform: PlatformId
  status: 'published' | 'observed' | 'login_required' | 'challenge_detected' | 'not_supported' | 'error'
  postId?: string
  url?: string
  error?: string
}

export interface RoamBrowseResult {
  ok: boolean
  platform: PlatformId
  status: 'ok' | 'login_required' | 'challenge_detected' | 'not_supported' | 'error'
  items: RoamFeedItem[]
  error?: string
}

export interface RoamInspectResult {
  ok: boolean
  platform: PlatformId
  status: 'ok' | 'login_required' | 'challenge_detected' | 'not_found' | 'not_supported' | 'error'
  item?: RoamFeedItem
  error?: string
}

export interface RoamInteractResult {
  ok: boolean
  platform: PlatformId
  action: string
  status: 'ok' | 'observed' | 'login_required' | 'challenge_detected' | 'not_supported' | 'error'
  detail?: string
  error?: string
}

export type InboundMessageHandler = (event: InboundSocialEvent) => void | Promise<void>

export interface SocialPlatformAdapter {
  readonly id: PlatformId
  readonly meta: PlatformMeta
  start(onInbound?: InboundMessageHandler): Promise<void>
  stop(): Promise<void>
  sendMessage(umo: string, payload: OutboundPayload): Promise<SendMessageResult>
  sendTyping?(umo: string): Promise<void>
  publishPost?(content: string, opts?: { imageUrl?: string }): Promise<PublishPostResult>
  browseFeed?(opts?: { tab?: string; limit?: number }): Promise<RoamBrowseResult>
  search?(keyword: string, limit?: number): Promise<RoamBrowseResult>
  inspectItem?(target: string): Promise<RoamInspectResult>
  interact?(
    target: string,
    action: string,
    opts?: { commentText?: string },
  ): Promise<RoamInteractResult>
  checkDirectMessages?(opts?: {
    emitInbound?: boolean
    baselineOnly?: boolean
  }): Promise<RoamBrowseResult>
  checkStatus?(): Promise<{ ready: boolean; detail: string }>
}
