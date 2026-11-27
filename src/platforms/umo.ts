import type { ChatType, InboundSocialEvent, OwnerChannelsConfig, PlatformId } from '../types.js'

export interface ParsedUmo {
  platform: PlatformId
  chatType: ChatType
  targetId: string
}

export function formatUmo(platform: PlatformId, chatType: ChatType, targetId: string): string {
  return `${platform}:${chatType}:${targetId}`
}

export function parseUmo(umo: string): ParsedUmo {
  const parts = umo.split(':')
  if (parts.length < 3) {
    throw new Error(`Invalid UMO format (expected platform:chatType:targetId): ${umo}`)
  }
  const platform = parts[0]
  const chatType = parts[1]
  const targetId = parts.slice(2).join(':')
  if (
    platform !== 'qq' &&
    platform !== 'bilibili' &&
    platform !== 'douyin' &&
    platform !== 'wecom'
  ) {
    throw new Error(`Unsupported platform in UMO: ${platform}`)
  }
  if (chatType !== 'private' && chatType !== 'feed' && chatType !== 'post') {
    throw new Error(`Unsupported chatType in UMO: ${chatType}`)
  }
  if (!targetId) {
    throw new Error(`Empty targetId in UMO: ${umo}`)
  }
  return { platform, chatType, targetId }
}

export function resolveOwnerUmo(
  platform: PlatformId,
  channels: OwnerChannelsConfig,
): string | null {
  if (platform === 'qq') {
    return channels.qq.trim() ? formatUmo('qq', 'private', channels.qq.trim()) : null
  }
  if (platform === 'bilibili') {
    return channels.bilibiliUid.trim() ? formatUmo('bilibili', 'private', channels.bilibiliUid.trim()) : null
  }
  if (platform === 'douyin') {
    const target = channels.douyinUid.trim() || channels.douyinName.trim()
    return target ? formatUmo('douyin', 'private', target) : null
  }
  if (platform === 'wecom') {
    const target = channels.wecomUserId?.trim()
    return target ? formatUmo('wecom', 'private', target) : null
  }
  return null
}

export function isOwnerInbound(event: InboundSocialEvent, channels: OwnerChannelsConfig): boolean {
  return resolveOwnerUmo(event.platform, channels) === event.umo &&
    event.umo === formatUmo(event.platform, 'private', event.senderId)
}
