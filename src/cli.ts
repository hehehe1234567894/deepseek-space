#!/usr/bin/env node
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { BrowserManager, PLATFORM_HOME_URLS } from './browser/browser-manager.js'
import { loadAppConfig, loadPersonaConfig } from './config.js'
import { CompanionDaemon } from './daemon/companion-daemon.js'
import { DecisionEngine } from './life/decision-engine.js'
import { createLogger } from './logger.js'
import { BilibiliAdapter } from './platforms/bilibili-adapter.js'
import { DouyinAdapter } from './platforms/douyin-adapter.js'
import { QQAdapter } from './platforms/qq-adapter.js'
import { LivingStore } from './storage/living-store.js'
import type { PlatformId } from './types.js'

const logger = createLogger('cli')
const CLI_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(CLI_DIR, '..')

async function cmdDaemon(args: string[]): Promise<void> {
  const configPath = readFlag(args, '--config')
  const daemon = new CompanionDaemon({ configPath })

  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}, shutting down...`)
    await daemon.stop()
    process.exit(0)
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))

  await daemon.start()
}

async function cmdWeb(args: string[]): Promise<void> {
  const configPath = readFlag(args, '--config')
  const config = loadAppConfig(configPath, REPO_ROOT)
  const patchPath = path.join(REPO_ROOT, 'cordis.patch.yml')
  const dshBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'dsh')
  const cmd = fs.existsSync(dshBin) ? dshBin : 'npx'
  const cmdArgs = fs.existsSync(dshBin)
    ? ['web', '--patch', patchPath, ...args]
    : ['dsh', 'web', '--patch', patchPath, ...args]

  fs.mkdirSync(config.dsh.dshHome, { recursive: true })
  const child = spawn(cmd, cmdArgs, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      DSH_HOME: config.dsh.dshHome,
    },
  })

  child.on('exit', (code) => {
    process.exit(code ?? 0)
  })
}

async function cmdLogin(args: string[]): Promise<void> {
  const platform = args[0] as PlatformId | undefined
  if (platform !== 'bilibili' && platform !== 'douyin' && platform !== 'qq') {
    process.stderr.write('用法: npm run login -- <bilibili|douyin|qq>\n')
    process.exit(1)
  }
  const configPath = readFlag(args.slice(1), '--config')
  const config = loadAppConfig(configPath, REPO_ROOT)
  const browser = new BrowserManager(config.storage.browserProfilesDir, config.browser)

  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  process.stderr.write(
    `\n即将为你打开 ${platform} 的真实 Chrome 窗口。\n请在打开的浏览器中扫码/登录账号，登录完成后回到终端按 Enter 保存登录态并退出。\n\n`,
  )

  const waitEnter = rl.question('完成登录后请按 Enter 键保存并关闭浏览器... ').then(() => undefined)
  try {
    await browser.openForLogin(platform, PLATFORM_HOME_URLS[platform], waitEnter)
    process.stderr.write(`已保存 ${platform} 登录配置至 ${browser.getProfileDir(platform)}\n`)
  } finally {
    rl.close()
    await browser.closeAll()
  }
}

async function cmdRoam(args: string[]): Promise<void> {
  const platform = (args[0] as PlatformId | undefined) ?? 'bilibili'
  if (platform !== 'bilibili' && platform !== 'douyin' && platform !== 'qq') {
    process.stderr.write('用法: npm run roam -- <bilibili|douyin|qq>\n')
    process.exit(1)
  }
  const configPath = readFlag(args.slice(1), '--config')
  const config = loadAppConfig(configPath, REPO_ROOT)
  const browser = new BrowserManager(config.storage.browserProfilesDir, config.browser)

  try {
    let result
    if (platform === 'bilibili') {
      const adapter = new BilibiliAdapter(config, { browserManager: browser })
      result = await adapter.browseFeed({ tab: 'popular', limit: 5 })
    } else if (platform === 'douyin') {
      const adapter = new DouyinAdapter(config, browser)
      result = await adapter.browseFeed({ limit: 3 })
    } else {
      const adapter = new QQAdapter(config, { browserManager: browser, listenInbound: false })
      result = await adapter.browseFeed({ limit: 5 })
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } finally {
    await browser.closeAll()
  }
}

async function cmdDoctor(args: string[]): Promise<void> {
  const configPath = readFlag(args, '--config')
  const config = loadAppConfig(configPath, REPO_ROOT)
  const persona = loadPersonaConfig(config.persona.file)
  const store = new LivingStore(config.storage.sqlitePath)
  const browser = new BrowserManager(config.storage.browserProfilesDir, config.browser)

  try {
    const qq = new QQAdapter(config, { browserManager: browser, listenInbound: false })
    const bili = new BilibiliAdapter(config, { browserManager: browser })
    const douyin = new DouyinAdapter(config, browser)
    const decisionEngine = new DecisionEngine(config.system1)

    const dshBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'dsh')
    const report = {
      nodeVersion: process.version,
      dshCliInstalled: fs.existsSync(dshBin),
      chromeBinaryExists: fs.existsSync(config.browser.executablePath),
      chromePath: config.browser.executablePath,
      deepseekApiKeyConfigured: Boolean(process.env.DEEPSEEK_API_KEY),
      personaName: persona.identity.name,
      sqlitePath: config.storage.sqlitePath,
      memoriesCount: store.listMemories(1000).length,
      observeMode: config.outbox.observeMode,
      drives: store.getDriveState(),
      system1: await decisionEngine.checkHealth(),
      platforms: {
        qq: await qq.checkStatus(),
        bilibili: await bili.checkStatus(),
        douyin: await douyin.checkStatus(),
      },
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } finally {
    await browser.closeAll()
    store.close()
  }
}

function readFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  if (idx >= 0 && args[idx + 1]) return args[idx + 1]
  return undefined
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2)
  switch (command) {
    case 'daemon':
      await cmdDaemon(rest)
      break
    case 'web':
      await cmdWeb(rest)
      break
    case 'login':
      await cmdLogin(rest)
      break
    case 'roam':
      await cmdRoam(rest)
      break
    case 'doctor':
      await cmdDoctor(rest)
      break
    default:
      process.stdout.write(
        [
          'DeepSeek Space — Living Multi-Platform AI Companion on DeepSeek Harness',
          '',
          '用法:',
          '  npm run daemon              启动 24/7 伴侣守护进程（QQ私聊 + 自主漫游 B站/抖音）',
          '  npm run web                 启动 DeepSeek Harness 官方 Web UI 并挂载活人伴侣插件',
          '  npm run login -- <platform> 打开真实 Chrome 扫码登录 (bilibili | douyin | qq)',
          '  npm run roam -- <platform>  单次测试漫游指定平台',
          '  npm run doctor              自检 Node、DSH CLI、Chrome 与各平台状态',
          '',
        ].join('\n'),
      )
  }
}

main().catch((err) => {
  logger.error('Fatal CLI error', err)
  process.exit(1)
})
