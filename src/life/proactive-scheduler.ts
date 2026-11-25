import type { ProactiveConfig, ProactiveState } from '../types.js'
import { getLocalHour } from './persona-engine.js'

export interface GateDecision {
  allowed: boolean
  reason: 'disabled' | 'quiet_hours' | 'cooldown' | 'ready'
}

export function isInQuietHours(
  now: Date,
  timezoneOffset: number,
  quietHours: [number, number],
): boolean {
  const localHour = getLocalHour(now, timezoneOffset)
  const [start, end] = quietHours
  if (start === end) return false
  return start < end
    ? localHour >= start && localHour < end
    : localHour >= start || localHour < end
}

export function shouldProactivelyContact(
  state: ProactiveState,
  now: Date,
  config: ProactiveConfig,
): GateDecision {
  if (!config.enabled) {
    return { allowed: false, reason: 'disabled' }
  }
  if (isInQuietHours(now, config.timezoneOffset, config.quietHours)) {
    return { allowed: false, reason: 'quiet_hours' }
  }
  if (state.lastContactAt) {
    const elapsedMs = now.getTime() - new Date(state.lastContactAt).getTime()
    if (elapsedMs < config.minContactIntervalMinutes * 60_000) {
      return { allowed: false, reason: 'cooldown' }
    }
  }
  return { allowed: true, reason: 'ready' }
}

export function shouldRoamNow(
  state: ProactiveState,
  now: Date,
  config: ProactiveConfig,
): GateDecision {
  if (!config.enabled) {
    return { allowed: false, reason: 'disabled' }
  }
  if (isInQuietHours(now, config.timezoneOffset, config.quietHours)) {
    return { allowed: false, reason: 'quiet_hours' }
  }
  if (state.lastRoamAt) {
    const elapsedMs = now.getTime() - new Date(state.lastRoamAt).getTime()
    if (elapsedMs < config.roamIntervalMinutes * 60_000) {
      return { allowed: false, reason: 'cooldown' }
    }
  }
  return { allowed: true, reason: 'ready' }
}
