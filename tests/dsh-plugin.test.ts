import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRegistrationOptions } from '@deepseek-ai/dsh-tools'
import * as plugin from '../src/dsh-plugin/index.js'
import { LivingStore } from '../src/storage/living-store.js'

describe('DeepSeek Harness living-companion plugin', () => {
  let tmpDir: string | null = null

  afterEach(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = null
    }
  })

  it('mounts on Cordis, registers prompt section & 9 tools, and produces zero stdout', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plugin-test-'))
    const personaFile = path.join(tmpDir, 'persona.yaml')
    const configFile = path.join(tmpDir, 'config.yaml')
    fs.copyFileSync(path.resolve('persona.example.yaml'), personaFile)
    fs.writeFileSync(
      configFile,
      [
        'persona:',
        `  file: "${personaFile}"`,
        'storage:',
        `  sqlitePath: "${path.join(tmpDir, 'test.sqlite')}"`,
        `  browserProfilesDir: "${path.join(tmpDir, 'profiles')}"`,
        'owner:',
        '  name: "测试主人"',
        '  channels:',
        '    qq: "10086"',
        '    bilibiliUid: "998877"',
      ].join('\n'),
      'utf8',
    )

    const registeredTools: ToolDefinition[] = []
    const registeredSections: Array<{ name: string; order: number; text: string | (() => string) }> = []

    const rootCtx = new Context()
    rootCtx.provide('tools', {
      register(def: ToolDefinition) {
        registeredTools.push(def)
        return () => undefined
      },
    } as never)
    rootCtx.provide('systemPrompt', {
      section(sec: { name: string; order: number; text: string | (() => string) }) {
        registeredSections.push(sec)
        return () => undefined
      },
      getSectionOrder(nameKey: string) {
        return nameKey === 'DEPLOYMENT_PERSONA_PREFIX' ? 0 : 100
      },
    } as never)

    let stdoutBytes = ''
    const originalWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutBytes += chunk.toString()
      return true
    }) as typeof process.stdout.write

    try {
      const fiber = rootCtx.plugin(plugin, { configPath: configFile })
      await new Promise((r) => setTimeout(r, 50))

      expect(plugin.name).toBe('living-companion')
      expect(plugin.inject).toEqual(['tools', 'systemPrompt'])
      expect(registeredSections).toHaveLength(1)
      expect(registeredSections[0]?.name).toBe('living-companion:persona')

      const promptText =
        typeof registeredSections[0]?.text === 'function'
          ? registeredSections[0].text()
          : registeredSections[0]?.text
      expect(promptText).toContain('林夏')
      expect(promptText).toContain('测试主人')

      const toolNames = registeredTools.map((t) => t.name)
      expect(toolNames).toEqual([
        'social_send_message',
        'social_publish_post',
        'bilibili_roam',
        'douyin_roam',
        'qq_qzone_roam',
        'life_update_state',
        'memory_manage',
        'promise_schedule',
        'roam_history_query',
      ])

      // Execute state, memory, promise, and history tools directly and validate against output.schema
      const lifeTool = registeredTools.find((t) => t.name === 'life_update_state')!
      const lifeOut = (await lifeTool.execute(
        {
          mood: '超级开心',
          energy: 90,
          activity: '刚逛完B站',
          experienceTitle: '计划去楼下买咖啡',
          experienceSummary: '顺便晒晒太阳',
          experienceStatus: 'planned',
        },
        {} as never,
      )) as {
        ok: boolean
        moodState: { mood: string }
        relationshipState?: { stage: string; intimacy: number }
        lifeEvent?: { id: string; status: string }
      }
      expect(lifeOut.ok).toBe(true)
      expect(lifeOut.moodState.mood).toBe('超级开心')
      expect(lifeOut.relationshipState?.stage).toBe('familiar')
      expect(lifeOut.lifeEvent?.status).toBe('planned')
      const createdEventId = lifeOut.lifeEvent!.id

      // Transition existing planned event to done using eventId + markSharedEventIds (no duplicate row)
      const transitioned = (await lifeTool.execute(
        {
          eventId: createdEventId,
          experienceStatus: 'done',
          experienceReason: '买完冰美式回来了',
          markSharedEventIds: [createdEventId],
        },
        {} as never,
      )) as {
        ok: boolean
        lifeEvent?: { id: string; status: string; reason?: string; sharedWithOwner: boolean }
      }
      expect(transitioned.ok).toBe(true)
      expect(transitioned.lifeEvent).toMatchObject({
        id: createdEventId,
        status: 'done',
        reason: '买完冰美式回来了',
        sharedWithOwner: true,
      })

      const updatedPrompt =
        typeof registeredSections[0]?.text === 'function'
          ? registeredSections[0].text()
          : registeredSections[0]?.text
      expect(updatedPrompt).toContain(`[已做] 计划去楼下买咖啡`)
      expect(updatedPrompt).toContain(`(id=${createdEventId})`)
      expect(updatedPrompt).not.toContain('还没跟主人分享的新鲜事')

      const douyinTool = registeredTools.find((t) => t.name === 'douyin_roam')!
      const douyinActionSchema = (
        douyinTool.parameters as { properties?: { action?: { enum?: string[] } } }
      ).properties?.action
      expect(douyinActionSchema?.enum).toContain('check_dm')

      const memTool = registeredTools.find((t) => t.name === 'memory_manage')!
      const memSaveOut = (await memTool.execute(
        { action: 'save', category: 'hobby', content: '主人喜欢独立游戏', importance: 8 },
        {} as never,
      )) as { ok: boolean }
      expect(memSaveOut.ok).toBe(true)

      const memSearchOut = (await memTool.execute(
        { action: 'search', query: '独立游戏' },
        {} as never,
      )) as { ok: boolean; memories: Array<{ content: string }> }
      expect(memSearchOut.ok).toBe(true)
      expect(memSearchOut.memories[0]?.content).toBe('主人喜欢独立游戏')

      const promiseTool = registeredTools.find((t) => t.name === 'promise_schedule')!
      const pOut = (await promiseTool.execute(
        {
          action: 'create',
          content: '提醒吃晚饭',
          dueAt: '2026-11-25T18:00:00+08:00',
          preferredPlatform: 'qq',
        },
        {} as never,
      )) as { ok: boolean; promise: { id: string } }
      expect(pOut.ok).toBe(true)

      const roamQueryTool = registeredTools.find((t) => t.name === 'roam_history_query')!
      const rOut = (await roamQueryTool.execute({ limit: 5 }, {} as never)) as {
        ok: boolean
        records: unknown[]
      }
      expect(rOut.ok).toBe(true)
      expect(Array.isArray(rOut.records)).toBe(true)

      expect(stdoutBytes).toBe('')
      await fiber.dispose()
    } finally {
      process.stdout.write = originalWrite
    }
  })

  it('gates tools/prompt to bound sessions when onlyBoundSessions is true and bridges to DSH schedule', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plugin-scoped-'))
    const personaFile = path.join(tmpDir, 'persona.yaml')
    const configFile = path.join(tmpDir, 'config.yaml')
    fs.copyFileSync(path.resolve('persona.example.yaml'), personaFile)
    fs.writeFileSync(
      configFile,
      [
        'dsh:',
        '  onlyBoundSessions: true',
        '  boundSessionIds: ["bound-session-1"]',
        'persona:',
        `  file: "${personaFile}"`,
        'storage:',
        `  sqlitePath: "${path.join(tmpDir, 'scoped.sqlite')}"`,
        `  browserProfilesDir: "${path.join(tmpDir, 'profiles')}"`,
      ].join('\n'),
      'utf8',
    )

    const registered: Array<{ def: ToolDefinition; opts?: ToolRegistrationOptions }> = []
    const sections: Array<{ text: string | ((ctx: unknown) => string) }> = []
    const scheduleCreateSpy = vi.fn(async () => ({ id: 'sched-999' }))

    const rootCtx = new Context()
    rootCtx.provide('tools', {
      register(def: ToolDefinition, opts?: ToolRegistrationOptions) {
        registered.push({ def, opts })
        return () => undefined
      },
    } as never)
    rootCtx.provide('systemPrompt', {
      section(sec: { text: string | ((ctx: unknown) => string) }) {
        sections.push(sec)
        return () => undefined
      },
      getSectionOrder() {
        return 0
      },
    } as never)
    rootCtx.provide('schedule', {
      create: scheduleCreateSpy,
    } as never)

    const fiber = rootCtx.plugin(plugin, { configPath: configFile })
    await new Promise((r) => setTimeout(r, 50))

    // Prompt section renders empty for unbound sessions, full prompt for bound sessions
    const renderSec = sections[0]!.text as (ctx: unknown) => string
    expect(renderSec({ agent: { session: { id: 'ordinary-session' } } })).toBe('')
    expect(renderSec({ agent: { session: { id: 'bound-session-1' } } })).toContain('林夏')

    // Tool `when` guard keeps ordinary sessions completely clean
    const firstTool = registered[0]!
    expect(
      firstTool.opts?.when?.({
        agent: { session: { id: 'ordinary-session' } },
      } as never),
    ).toBe(false)
    expect(
      firstTool.opts?.when?.({
        agent: { session: { id: 'bound-session-1' } },
      } as never),
    ).toBe(true)

    // Creating a future promise bridges cleanly into ctx.schedule.create
    const promiseTool = registered.find((r) => r.def.name === 'promise_schedule')!.def
    const futureIso = new Date(Date.now() + 3_600_000).toISOString()
    const out = (await promiseTool.execute(
      {
        action: 'create',
        content: '明晚九点提醒喝水',
        dueAt: futureIso,
        preferredPlatform: 'qq',
      },
      { agent: { session: { id: 'bound-session-1' } } } as never,
    )) as { ok: boolean; dshScheduleId?: string }

    expect(out.ok).toBe(true)
    expect(out.dshScheduleId).toBe('sched-999')
    expect(scheduleCreateSpy).toHaveBeenCalledTimes(1)

    const store = new LivingStore(path.join(tmpDir, 'scoped.sqlite'))
    try {
      const qq = { agent: { session: { id: 'incoming-qq' } } }
      const bili = { agent: { session: { id: 'incoming-bili' } } }
      const qqScope = { umo: 'qq:private:10086' }
      const biliScope = { umo: 'bilibili:private:998877' }
      store.setConversationScope('incoming-qq', qqScope)
      store.setConversationScope('incoming-bili', biliScope)
      expect(renderSec(qq)).toContain('林夏')
      expect(firstTool.opts?.when?.(qq as never)).toBe(true)
      const memory = registered.find(({ def }) => def.name === 'memory_manage')!.def
      await memory.execute({ action: 'save', content: '月港的交付日是周五', tags: ['月港'] }, qq as never)
      expect(await memory.execute({ action: 'search', query: '月港' }, bili as never))
        .toMatchObject({ ok: true, memories: [] })
      store.setConversationScope('incoming-bili', { ...biliScope, continuedUmos: [qqScope.umo] })
      expect(await memory.execute({ action: 'search', query: '月港' }, bili as never))
        .toMatchObject({ ok: true, memories: [{ content: '月港的交付日是周五' }] })
      const old = store.saveMemory({ category: 'preference', content: '咖啡只喝冰的', umo: qqScope.umo })
      const inbound = store.recordSocialMessage({
        platform: 'qq', umo: qqScope.umo, direction: 'inbound', senderId: '10086', content: '我现在只喝热咖啡',
      })
      await expect(memory.execute({ action: 'replace', memoryId: old.id, content: '咖啡只喝热的' }, qq as never))
        .resolves.toMatchObject({ ok: false })
      store.setConversationScope('incoming-qq', { ...qqScope, inboundId: inbound.id, memoryRevisionAllowed: true })
      store.setConversationScope('incoming-bili', { ...biliScope, inboundId: inbound.id, memoryRevisionAllowed: true })
      await expect(memory.execute({ action: 'forget', memoryId: old.id }, bili as never))
        .resolves.toMatchObject({ ok: false })
      await expect(memory.execute({ action: 'replace', memoryId: old.id, content: '咖啡只喝热的' }, qq as never))
        .resolves.toMatchObject({ ok: true, memory: { sourceMessageId: inbound.id, confirmedAt: expect.any(String) } })
      const found = store.searchMemories('咖啡', 4, qqScope)
      expect(found.map(({ content }) => content)).toEqual(['咖啡只喝热的'])
      expect(store.saveMemory({ category: 'preference', content: '咖啡只喝冰的', umo: qqScope.umo }).retiredAt).toBeTruthy()
      await expect(memory.execute({ action: 'forget', memoryId: found[0]!.id }, qq as never))
        .resolves.toMatchObject({ ok: true, memory: { retiredAt: expect.any(String) } })
      expect(store.searchMemories('咖啡', 4, qqScope)).toEqual([])
      store.setConversationScope('incoming-qq', null)
      expect(renderSec(qq)).toBe('')
    } finally {
      store.close()
    }

    await fiber.dispose()
  })
})
