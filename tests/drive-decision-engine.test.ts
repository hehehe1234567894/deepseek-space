import { describe, expect, it, vi } from 'vitest'
import { DecisionEngine } from '../src/life/decision-engine.js'
import {
  applyImpulseCompletionEffect,
  applyOwnerMessageEffect,
  evolveDrives,
  evolveRelationship,
} from '../src/life/drive-engine.js'
import type { DriveState } from '../src/types.js'

const BASE_DRIVES: DriveState = {
  boredom: 30,
  loneliness: 25,
  irritation: 10,
  shareUrge: 20,
  energy: 80,
  lastTickAt: '2026-11-25T05:00:00.000Z',
  unansweredOutboundSince: null,
  consecutiveIdleWakes: 0,
}

describe('DriveEngine & Laya/Jev DecisionEngine', () => {
  it('evolves drives differently during awake hours, quiet hours, and cold-shoulder windows', () => {
    const dayNow = new Date('2026-11-25T06:00:00.000Z') // 14:00 UTC+8
    const awake = evolveDrives(BASE_DRIVES, {
      now: dayNow,
      timezoneOffset: 8,
      quietHours: [0, 7],
      proactiveState: {
        lastContactAt: null,
        lastContactByPlatform: {},
        lastRoamAt: null,
        lastRoamPlatform: null,
      },
      unsharedCount: 2,
    })

    expect(awake.boredom).toBeGreaterThan(BASE_DRIVES.boredom)
    expect(awake.loneliness).toBeGreaterThan(BASE_DRIVES.loneliness)
    expect(awake.shareUrge).toBeGreaterThan(BASE_DRIVES.shareUrge)
    expect(awake.energy).toBeLessThan(BASE_DRIVES.energy)

    // Cold-shoulder slows loneliness & shareUrge growth by 50%, adds mild hurt after 180m
    const unanswered = evolveDrives(
      {
        ...BASE_DRIVES,
        unansweredOutboundSince: '2026-11-25T01:00:00.000Z',
      },
      {
        now: dayNow,
        timezoneOffset: 8,
        quietHours: [0, 7],
        proactiveState: {
          lastContactAt: '2026-11-25T01:00:00.000Z',
          lastContactByPlatform: { qq: '2026-11-25T01:00:00.000Z' },
          lastRoamAt: null,
          lastRoamPlatform: null,
        },
        unsharedCount: 2,
      },
    )
    expect(unanswered.loneliness).toBeLessThan(awake.loneliness)
    expect(unanswered.irritation).toBeGreaterThan(BASE_DRIVES.irritation)

    // Quiet hours recover energy and cool down boredom
    const nightNow = new Date('2026-11-25T20:00:00.000Z') // 04:00 UTC+8
    const rested = evolveDrives(
      { ...BASE_DRIVES, energy: 40, boredom: 60, lastTickAt: '2026-11-25T19:00:00.000Z' },
      {
        now: nightNow,
        timezoneOffset: 8,
        quietHours: [0, 7],
        proactiveState: {
          lastContactAt: null,
          lastContactByPlatform: {},
          lastRoamAt: null,
          lastRoamPlatform: null,
        },
        unsharedCount: 0,
      },
    )
    expect(rested.energy).toBeGreaterThan(40)
    expect(rested.boredom).toBeLessThan(60)
  })

  it('updates irritation/loneliness on owner message tone and applies idle backoff', () => {
    const perfunctory = applyOwnerMessageEffect(
      { ...BASE_DRIVES, consecutiveIdleWakes: 3 },
      'perfunctory',
    )
    expect(perfunctory.irritation).toBeGreaterThan(BASE_DRIVES.irritation)
    expect(perfunctory.consecutiveIdleWakes).toBe(0)

    const idleAfter = applyImpulseCompletionEffect(BASE_DRIVES, 'roam_bilibili', new Date(), false)
    expect(idleAfter.consecutiveIdleWakes).toBe(1)
  })

  it('calls Laya/Jev /v1/systemone and falls back cleanly to heuristic with backoff', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          results: {
            wake_up: { decision: true, confidence: 0.91 },
            impulse: { choice: 'ambient_life_event', confidence: 0.86 },
            tone: { choice: 'bored', confidence: 0.8 },
            ambient_category: { choice: 'pet_moment', confidence: 0.88 },
          },
        }),
      ),
    )

    const engine = new DecisionEngine(
      {
        provider: 'laya',
        baseUrl: 'http://127.0.0.1:8000',
        endpointPath: '/v1/systemone',
        apiKey: '',
        timeoutMs: 1000,
        fallbackToHeuristic: true,
      },
      fetchMock as unknown as typeof fetch,
    )

    const res = await engine.evaluateWakeup({
      drives: { ...BASE_DRIVES, boredom: 70 },
      proactiveState: {
        lastContactAt: null,
        lastContactByPlatform: {},
        lastRoamAt: null,
        lastRoamPlatform: null,
      },
      duePromisesCount: 0,
      unsharedRoamCount: 0,
      unsharedLifeCount: 0,
      recentLifeTitles: ['早上出门买冰美式'],
      inQuietHours: false,
      canContactOwner: true,
      canRoam: true,
      enabledPlatforms: ['bilibili', 'douyin'],
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(res.shouldWakeLlm).toBe(true)
    expect(res.source).toBe('laya')
    expect(res.impulse).toBe('ambient_life_event')
    expect(res.ambientEventCategory).toBe('pet_moment')
    expect(res.editedContextPrompt).toContain('早上出门买冰美式')

    // Offline Laya falls back to heuristic + respects consecutiveIdleWakes backoff
    const offlineFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    const fallbackEngine = new DecisionEngine(
      {
        provider: 'laya',
        baseUrl: 'http://127.0.0.1:8000',
        endpointPath: '/v1/systemone',
        apiKey: '',
        timeoutMs: 500,
        fallbackToHeuristic: true,
      },
      offlineFetch as unknown as typeof fetch,
    )

    const backedOff = await fallbackEngine.evaluateWakeup({
      drives: { ...BASE_DRIVES, boredom: 58, consecutiveIdleWakes: 3 },
      proactiveState: {
        lastContactAt: null,
        lastContactByPlatform: {},
        lastRoamAt: null,
        lastRoamPlatform: null,
      },
      duePromisesCount: 0,
      unsharedRoamCount: 0,
      unsharedLifeCount: 0,
      recentLifeTitles: [],
      inQuietHours: false,
      canContactOwner: false,
      canRoam: true,
      enabledPlatforms: ['bilibili'],
    })

    expect(backedOff.source).toBe('heuristic')
    expect(backedOff.shouldWakeLlm).toBe(false)
    expect(backedOff.impulse).toBe('rest')
  })

  it('evolves relationship intimacy and stage across owner message tones', () => {
    const start = {
      stage: 'familiar' as const,
      intimacy: 63,
      updatedAt: '2026-11-25T05:00:00.000Z',
    }

    const warmStep = evolveRelationship(start, 'warm', new Date('2026-11-25T05:05:00.000Z'))
    expect(warmStep.intimacy).toBe(65)
    expect(warmStep.stage).toBe('close')

    const perfunctoryStep = evolveRelationship(
      warmStep,
      'perfunctory',
      new Date('2026-11-25T05:10:00.000Z'),
    )
    expect(perfunctoryStep.intimacy).toBe(63)
    expect(perfunctoryStep.stage).toBe('familiar')

    const casualShort = evolveRelationship(
      perfunctoryStep,
      'casual',
      new Date('2026-11-25T05:15:00.000Z'),
    )
    expect(casualShort.intimacy).toBe(63)

    const casualLong = evolveRelationship(
      perfunctoryStep,
      'casual',
      new Date('2026-11-25T06:00:00.000Z'),
    )
    expect(casualLong.intimacy).toBe(64)

    const playfulStep = evolveRelationship(
      casualLong,
      'playful',
      new Date('2026-11-25T06:05:00.000Z'),
    )
    expect(playfulStep.intimacy).toBe(65)
    expect(playfulStep.stage).toBe('close')

    const stressedStep = evolveRelationship(
      playfulStep,
      'stressed',
      new Date('2026-11-25T06:10:00.000Z'),
    )
    expect(stressedStep.intimacy).toBe(66)
  })
})
