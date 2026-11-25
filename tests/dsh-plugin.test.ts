import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import * as plugin from '../src/dsh-plugin/index.js'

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
          experienceTitle: '看到好玩的视频',
          experienceSummary: '是一个讲小猫的日常',
        },
        {} as never,
      )) as { ok: boolean; moodState: { mood: string } }
      expect(lifeOut.ok).toBe(true)
      expect(lifeOut.moodState.mood).toBe('超级开心')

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
})
