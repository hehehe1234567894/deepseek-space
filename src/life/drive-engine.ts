import type {
  DriveState,
  OwnerMessageTone,
  ProactiveState,
  RelationshipStage,
  RelationshipState,
  WakeupImpulse,
} from '../types.js'
import { getLocalHour } from './persona-engine.js'
import { isInQuietHours } from './proactive-scheduler.js'

export interface DriveEvolutionContext {
  now: Date
  timezoneOffset: number
  quietHours: [number, number]
  proactiveState: ProactiveState
  unsharedCount: number
}

function clamp(value: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, Math.round(value)))
}

export function evolveDrives(
  prev: DriveState,
  ctx: DriveEvolutionContext,
): DriveState {
  const prevMs = new Date(prev.lastTickAt).getTime()
  const nowMs = ctx.now.getTime()
  const elapsedMinutes = Number.isFinite(prevMs)
    ? Math.max(0, Math.min(360, (nowMs - prevMs) / 60_000))
    : 10

  const quiet = isInQuietHours(ctx.now, ctx.timezoneOffset, ctx.quietHours)
  const localHour = getLocalHour(ctx.now, ctx.timezoneOffset)

  let { boredom, loneliness, irritation, shareUrge, energy } = prev

  if (quiet) {
    energy = clamp(energy + elapsedMinutes * 0.45)
    boredom = clamp(boredom - elapsedMinutes * 0.25)
    shareUrge = clamp(shareUrge - elapsedMinutes * 0.15)
    irritation = clamp(irritation - elapsedMinutes * 0.2)
  } else {
    const lastRoamMs = ctx.proactiveState.lastRoamAt
      ? new Date(ctx.proactiveState.lastRoamAt).getTime()
      : 0
    const lastContactMs = ctx.proactiveState.lastContactAt
      ? new Date(ctx.proactiveState.lastContactAt).getTime()
      : 0
    const recentlyActive =
      (lastRoamMs > 0 && nowMs - lastRoamMs < 20 * 60_000) ||
      (lastContactMs > 0 && nowMs - lastContactMs < 20 * 60_000)

    boredom = clamp(
      recentlyActive
        ? boredom - elapsedMinutes * 0.15
        : boredom + elapsedMinutes * 0.42,
    )

    const nightMultiplier = localHour >= 21 || localHour < 1 ? 1.5 : 1.0
    const coldShoulderMultiplier = prev.unansweredOutboundSince ? 0.5 : 1.0
    loneliness = clamp(
      loneliness + elapsedMinutes * 0.28 * nightMultiplier * coldShoulderMultiplier,
    )
    energy = clamp(energy - elapsedMinutes * 0.14, 15, 100)

    if (ctx.unsharedCount > 0) {
      const factor = Math.min(2, ctx.unsharedCount)
      shareUrge = clamp(shareUrge + elapsedMinutes * 0.35 * factor * coldShoulderMultiplier)
    } else {
      shareUrge = clamp(shareUrge - elapsedMinutes * 0.12)
    }

    if (prev.unansweredOutboundSince) {
      const waitingMs = nowMs - new Date(prev.unansweredOutboundSince).getTime()
      if (waitingMs > 180 * 60_000) {
        irritation = clamp(irritation + elapsedMinutes * 0.15, 0, 45)
      }
    } else {
      irritation = clamp(irritation - elapsedMinutes * 0.2)
    }
  }

  return {
    boredom,
    loneliness,
    irritation,
    shareUrge,
    energy,
    lastTickAt: ctx.now.toISOString(),
    unansweredOutboundSince: prev.unansweredOutboundSince,
    consecutiveIdleWakes: prev.consecutiveIdleWakes,
  }
}

export function applyOwnerMessageEffect(
  prev: DriveState,
  tone: OwnerMessageTone,
  now: Date = new Date(),
): DriveState {
  let { boredom, loneliness, irritation, shareUrge, energy } = prev

  boredom = clamp(boredom - 22)
  loneliness = clamp(loneliness - 30)

  switch (tone) {
    case 'warm':
    case 'playful':
      irritation = clamp(irritation - 22)
      energy = clamp(energy + 6)
      shareUrge = clamp(shareUrge + 8)
      break
    case 'stressed':
      irritation = clamp(irritation - 10)
      shareUrge = clamp(shareUrge - 10)
      break
    case 'perfunctory':
      irritation = clamp(irritation + 18, 0, 75)
      shareUrge = clamp(shareUrge - 15)
      break
    case 'casual':
      irritation = clamp(irritation - 8)
      break
  }

  return {
    boredom,
    loneliness,
    irritation,
    shareUrge,
    energy,
    lastTickAt: now.toISOString(),
    unansweredOutboundSince: null,
    consecutiveIdleWakes: 0,
  }
}

export function applyImpulseCompletionEffect(
  prev: DriveState,
  impulse: WakeupImpulse,
  now: Date = new Date(),
  producedRealWork = true,
): DriveState {
  let { boredom, loneliness, irritation, shareUrge, energy } = prev

  switch (impulse) {
    case 'roam_bilibili':
    case 'roam_douyin':
    case 'roam_qzone':
      boredom = clamp(boredom - 35)
      energy = clamp(energy - 5, 10, 100)
      break
    case 'ambient_life_event':
      boredom = clamp(boredom - 25)
      shareUrge = clamp(shareUrge + 18)
      energy = clamp(energy - 4, 10, 100)
      break
    case 'contact_owner':
      loneliness = clamp(loneliness - 30)
      shareUrge = clamp(shareUrge - 35)
      boredom = clamp(boredom - 15)
      break
    case 'publish_post':
    case 'write_diary':
      boredom = clamp(boredom - 22)
      loneliness = clamp(loneliness - 10)
      shareUrge = clamp(shareUrge - 15)
      irritation = clamp(irritation - 10)
      break
    case 'fulfill_promise':
      boredom = clamp(boredom - 10)
      loneliness = clamp(loneliness - 15)
      break
    case 'rest':
      break
  }

  return {
    boredom,
    loneliness,
    irritation,
    shareUrge,
    energy,
    lastTickAt: now.toISOString(),
    unansweredOutboundSince: prev.unansweredOutboundSince,
    consecutiveIdleWakes: producedRealWork ? 0 : Math.min(5, prev.consecutiveIdleWakes + 1),
  }
}

export function stageForIntimacy(intimacy: number): RelationshipStage {
  if (intimacy < 20) return 'stranger'
  if (intimacy < 40) return 'acquaintance'
  if (intimacy < 65) return 'familiar'
  if (intimacy < 85) return 'close'
  return 'deep'
}

export function evolveRelationship(
  prev: RelationshipState,
  tone: OwnerMessageTone,
  now: Date = new Date(),
): RelationshipState {
  const prevMs = new Date(prev.updatedAt).getTime()
  const elapsedMinutes = Number.isFinite(prevMs)
    ? Math.max(0, (now.getTime() - prevMs) / 60_000)
    : 30

  let delta = 0
  switch (tone) {
    case 'warm':
      delta = 2
      break
    case 'playful':
    case 'stressed':
      delta = 1
      break
    case 'perfunctory':
      delta = -2
      break
    case 'casual':
      delta = elapsedMinutes >= 30 ? 1 : 0
      break
  }

  const intimacy = clamp(prev.intimacy + delta)
  return {
    stage: stageForIntimacy(intimacy),
    intimacy,
    updatedAt: now.toISOString(),
  }
}
