#!/usr/bin/env node
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { Writable } from 'node:stream'
import { ACCOUNT_FIELDS, isAccountPlatform, issueQqPanelGrant, loadAccountPanelToken, readAccountSettings, saveAccountSettings, setOneBotBridge, setDialogueSending, readDialogueSending } from './accounts/account-settings.js'
import { deployLocalNapCat, startBundledNapCat } from './accounts/napcat-deployment.js'
import { HarnessDialogues } from './accounts/harness-dialogues.js'
import { AccountSetup } from './accounts/account-setup.js'
import { loadAccountOverlay } from './accounts/account-overlay.js'
import { startAccountServer } from './accounts/account-server.js'
import { BrowserManager, PLATFORM_HOME_URLS } from './browser/browser-manager.js'
import { loadAppConfig, loadPersonaConfig, resolveConfigFile, resolveHarnessWorkspace } from './config.js'
import { CompanionDaemon } from './daemon/companion-daemon.js'
import { DecisionEngine } from './life/decision-engine.js'
import { createLogger } from './logger.js'
import { BilibiliAdapter } from './platforms/bilibili-adapter.js'
import { DouyinAdapter } from './platforms/douyin-adapter.js'
import { QQAdapter } from './platforms/qq-adapter.js'
import { WeComAdapter } from './platforms/wecom-adapter.js'
import { LivingStore } from './storage/living-store.js'
import type { PlatformId } from './types.js'
import { DashboardServer } from './web/dashboard-server.js'

const logger = createLogger('cli')
const CLI_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(CLI_DIR, '..')

function cliUsage(command: string, args = ''): string {
  if (process.env.DSH_SPACE_DEPLOYMENT === 'windows') return `.\\deepseek-space.cmd ${command}${args ? ' ' + args : ''}`
  const packaged = process.env.DSH_SPACE_DEPLOYMENT === 'native' || process.env.DSH_SPACE_DEPLOYMENT === 'container'
  if (packaged) return `deepseek-space ${command}${args ? ' ' + args : ''}`
  return `npm run ${command}${args ? ' -- ' + args : ''}`
}

function launchBundledNapCat(configPath: string): void {
  if (process.env.DSH_SPACE_DEPLOYMENT === 'container') return
  void startBundledNapCat(configPath, path.join(REPO_ROOT, 'deploy', 'run-napcat-local.sh')).catch(() => {
    logger.warn('本机 NapCat 未能自动启动，请检查本机容器或运行目录。')
  })
}

async function cmdDaemon(args: string[]): Promise<void> {
  const configPath = resolveConfigFile(readFlag(args, '--config'), REPO_ROOT)
  const daemon = new CompanionDaemon({ configPath })
  launchBundledNapCat(configPath)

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
  const configPath = resolveConfigFile(readFlag(args, '--config'), REPO_ROOT)
  const config = loadAppConfig(configPath, REPO_ROOT)
  launchBundledNapCat(configPath)
  const patchPath = path.join(REPO_ROOT, 'cordis.patch.yml')
  const dshBin = config.dsh.cliPath ?? resolveHarnessCli()
  const configFlag = args.indexOf('--config')
  const webArgs = configFlag === -1 ? args : args.filter((_, index) => index !== configFlag && index !== configFlag + 1)

  fs.mkdirSync(config.dsh.dshHome, { recursive: true })
  const child = spawn(process.execPath, [dshBin, 'web', '--patch', patchPath, ...webArgs], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      DEEPSEEK_API_KEY: config.dsh.deepSeekApiKey || process.env.DEEPSEEK_API_KEY,
      DSH_HOME: config.dsh.dshHome,
      DSH_SPACE_DAEMON_CONFIG: configPath,
    },
  })

  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => { process.exitCode = code ?? 0; resolve() })
  })
}

function resolveHarnessCli(): string {
  const manifestPath = createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { bin: { dsh: string } }
  return path.join(path.dirname(manifestPath), manifest.bin.dsh)
}

async function cmdLogin(args: string[]): Promise<void> {
  const platform = args[0] as PlatformId | undefined
  if (platform !== 'bilibili' && platform !== 'douyin' && platform !== 'qq') {
    process.stderr.write(`用法 ${cliUsage('login', '<bilibili|douyin|qq>')}\n`)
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
  const persona = loadPersonaConfig(config.persona.file, config.persona.overrides)
  const store = new LivingStore(config.storage.sqlitePath)
  const browser = new BrowserManager(config.storage.browserProfilesDir, config.browser)

  try {
    const qq = new QQAdapter(config, { browserManager: browser, listenInbound: false })
    const bili = new BilibiliAdapter(config, { browserManager: browser })
    const douyin = new DouyinAdapter(config, browser)
    const wecom = new WeComAdapter(config, { listenInbound: false })
    const decisionEngine = new DecisionEngine(config.system1)

    const dshBin = config.dsh.cliPath ?? resolveHarnessCli()
    const report = {
      nodeVersion: process.version,
      dshCliInstalled: fs.existsSync(dshBin),
      chromeBinaryExists: fs.existsSync(config.browser.executablePath),
      chromePath: config.browser.executablePath,
      deepseekApiKeyConfigured: Boolean(config.dsh.deepSeekApiKey),
      personaName: persona.identity.name,
      sqlitePath: config.storage.sqlitePath,
      memoriesCount: store.listMemories(1000).length,
      observeMode: config.outbox.observeMode,
      drives: store.getDriveState(),
      system1: await decisionEngine.checkHealth(),
      vision: {
        enabled: config.vision.enabled,
        configured: Boolean(config.vision.baseUrl.trim() && config.vision.model.trim()),
        model: config.vision.model || null,
      },
      worldContext: {
        enabled: config.worldContext.enabled,
        city: config.worldContext.city || persona.identity.city,
        cached: store.getWorldContext(),
      },
      dashboard: {
        enabled: config.dashboard.enabled,
        host: config.dashboard.host,
        port: config.dashboard.port,
      },
      todayAutonomousWakes: store.countTodayAutonomousWakes(config.proactive.timezoneOffset),
      recentAlerts: store.listDecisionLogs(5, 'alert'),
      platforms: {
        qq: await qq.checkStatus(),
        bilibili: await bili.checkStatus(),
        douyin: await douyin.checkStatus(),
        wecom: await wecom.checkStatus(),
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

async function cmdDashboard(args: string[]): Promise<void> {
  const configPath = readFlag(args, '--config')
  const portOverride = readFlag(args, '--port')
  const hostOverride = readFlag(args, '--host')
  const config = loadAppConfig(configPath, REPO_ROOT)
  const persona = loadPersonaConfig(config.persona.file, config.persona.overrides)
  const store = new LivingStore(config.storage.sqlitePath)

  const server = new DashboardServer({
    config,
    persona,
    store,
    ...(hostOverride ? { host: hostOverride } : {}),
    ...(portOverride ? { port: Number(portOverride) } : {}),
  })

  const info = await server.start()
  process.stderr.write(`DeepSeek Space 控制台已启动: ${info.url}\n`)

  const shutdown = async () => {
    await server.stop()
    store.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}

async function withAccountInput(work: (ask: (label: string, secret?: boolean) => Promise<string>) => Promise<void>): Promise<void> {
  if (!process.stdin.isTTY) throw new Error('请在本机交互终端填写账号设置。')
  let muted = false
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (muted) done()
      else process.stderr.write(chunk, done)
    },
  })
  const input = readline.createInterface({ input: process.stdin, output, terminal: true })
  try {
    await work(async (label, secret = false) => {
      if (!secret) return input.question(label + ' > ')
      process.stderr.write(label + '（隐藏输入） > ')
      muted = true
      try {
        return await input.question('')
      } finally {
        muted = false
        process.stderr.write('\n')
      }
    })
  } finally {
    input.close()
  }
}

async function cmdQqSetup(configPath: string, args: string[]): Promise<void> {
  const { platforms: { qq }, owner } = loadAppConfig(configPath)
  if (args.includes('--if-unconfigured')) {
    const settings = readAccountSettings(configPath, 'qq')
    if (Object.keys(settings).length || owner.channels.qq || qq.officialAppId ||
        (qq.mode === 'onebot_v11' && (qq.onebotWsUrl || qq.onebotHttpUrl || qq.onebotReverseWsPort))) return
  }
  const requested = args[0]?.startsWith('--') ? undefined : args[0]
  if (requested && !['napcat', 'external', 'official'].includes(requested)) {
    throw new Error('可用方式为 napcat、external 或 official。')
  }
  const existingOwner = qq.mode === 'onebot_v11' ? owner.channels.qq : ''
  const explicitOwner = readFlag(args, '--owner-qq')
  const explicitUrl = readFlag(args, '--url')
  const validateOwner = (input: string | undefined) => {
    const candidate = input?.trim() || existingOwner
    if (!/^\d{3,20}$/.test(candidate)) throw new Error('请输入用来私聊伴侣的 QQ 号，或使用 --owner-qq。')
    return candidate
  }
  const configure = (mode: string, ownerId?: string, url = '', token = '') => {
    if (mode === 'official') {
      saveAccountSettings(configPath, 'qq', { mode: 'official_v2' })
      process.stderr.write('已选择官方 QQ Bot。可在账号面板填写 AppID、AppSecret 和回调端口。\n')
    } else if (mode === 'external') {
      setOneBotBridge(configPath, url, token, undefined, validateOwner(ownerId))
      process.stderr.write('已保存外部 OneBot 地址和主人 QQ 号。伴侣启动时读取。\n')
    } else if (mode === 'napcat') {
      const account = validateOwner(ownerId)
      const deployment = deployLocalNapCat(configPath, readFlag(args, '--image'))
      setOneBotBridge(configPath, deployment.wsUrl, deployment.accessToken, 'docker', account)
      process.stderr.write(`OneBot 和主人 QQ 号已设置。打开 ${deployment.webUi} 扫码授权。本机登录令牌文件 ${deployment.tokenFile}。\n`)
    } else {
      throw new Error('可用方式为 napcat、external 或 official。')
    }
  }
  if (requested === 'official' || (!requested && !process.stdin.isTTY)) {
    configure('official')
    return
  }
  if (!process.stdin.isTTY) {
    configure(requested ?? 'official', explicitOwner, explicitUrl)
    return
  }
  await withAccountInput(async (ask) => {
    while (true) {
      const option = requested === 'napcat' ? '1' : requested === 'external' ? '2'
        : await ask('QQ 接入选项：1 本机部署 NapCat · 2 接入已有 NapCat / OneBot · 3 官方 QQ Bot（默认）')
      const choice = option.trim()
      if (!choice || choice === '3') {
        configure('official')
        return
      }
      if (choice !== '1' && choice !== '2') {
        process.stderr.write('请输入 1、2 或 3。\n')
        continue
      }
      try {
        const account = validateOwner(explicitOwner ?? await ask(existingOwner
          ? '给伴侣发私聊的主人 QQ 号（留空保留已绑定号码）'
          : '给伴侣发私聊的主人 QQ 号'))
        if (choice === '1') configure('napcat', account)
        else {
          const url = explicitUrl ?? await ask('OneBot 正向 WebSocket 地址')
          const address = new URL(url.trim())
          const maySendToken = address.protocol === 'wss:' ||
            (address.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname))
          const token = maySendToken ? await ask('OneBot 访问令牌（可留空）', true) : ''
          configure('external', account, url, token)
        }
        return
      } catch (error) {
        if (requested) throw error
        process.stderr.write((error as Error).message + '\n')
      }
    }
  })
}

async function cmdAccounts(args: string[]): Promise<void> {
  const configPath = resolveConfigFile(readFlag(args, '--config'), REPO_ROOT)
  const [action = 'status', platform] = args
  if (action === 'setup-qq') {
    await cmdQqSetup(configPath, args.slice(1))
    return
  }
  const setup = new AccountSetup(configPath)
  if (action === 'dialogues') {
    if (platform === 'on' || platform === 'off') setDialogueSending(configPath, platform === 'on')
    else if (platform !== undefined && platform !== 'status') throw new Error('用法 ' + cliUsage('accounts', 'dialogues <on|off|status>'))
    process.stdout.write(readDialogueSending(configPath).enabled ? '远程对话发送已开启。\n' : '远程对话发送已关闭。\n')
    return
  }
  if (action === 'pair-qq') {
    const pairing = setup.pairQq()
    if (!pairing) throw new Error(`请先运行 ${cliUsage('accounts', 'qq')}，选择官方机器人并填写 AppID、AppSecret 和回调端口。`)
    process.stdout.write(`请在 5 分钟内私聊发送给 QQ 机器人：${pairing.message}\n`)
    return
  }
  if (action === 'qq-panel-code') {
    process.stdout.write(issueQqPanelGrant(configPath) + '\n')
    return
  }
  if (action === 'web') {
    loadAppConfig(configPath)
    const port = Number(readFlag(args, '--port') ?? (process.env.DSH_SPACE_ACCOUNTS_PORT || '3790'))
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('账号面板端口无效。')
    const access = loadAccountPanelToken(configPath, process.env.DSH_SPACE_ACCOUNTS_TOKEN)
    const virtualIp = readFlag(args, '--easytier-ip')
    const overlay = virtualIp ? loadAccountOverlay(virtualIp, readFlag(args, '--tls-cert'), readFlag(args, '--tls-key')) : undefined
    const panel = await startAccountServer(setup, { port, token: access.token, overlay, dialogues: new HarnessDialogues(configPath, resolveHarnessWorkspace(REPO_ROOT)) })
    launchBundledNapCat(configPath)
    process.stderr.write('账号绑定面板 ' + panel.url + '\n')
    process.stderr.write('登录用户名 accounts。令牌来源 ' + (access.file ?? 'DSH_SPACE_ACCOUNTS_TOKEN') + '\n')
    const close = () => { void panel.close() }
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
    return
  }
  try {
    if (action === 'status') {
      process.stdout.write(JSON.stringify(setup.status(), null, 2) + '\n')
      return
    }
    if (action === 'verify' && (platform === 'bilibili' || platform === 'douyin')) {
      process.stdout.write(JSON.stringify({ platform, login: await setup.verify(platform) }) + '\n')
      return
    }
    if (action === 'wechat' || action === 'wecom') {
      process.stderr.write(action === 'wechat'
        ? '请在账号面板的「个人微信 · ClawBot」中扫码授权。\n'
        : '企业微信应用请在 Ubuntu 终端编辑配置文件中的 platforms.wecom。\n')
      return
    }
    if (!isAccountPlatform(action)) {
      throw new Error('用法 ' + cliUsage('accounts', '<status|web|qq|setup-qq|qq-panel-code|pair-qq|bilibili|douyin|verify|dialogues>'))
    }
    await withAccountInput(async (ask) => {
      const fields: Record<string, string> = {}
      process.stderr.write('留空保留现有设置。\n')
      for (const field of ACCOUNT_FIELDS[action]) {
        fields[field.key] = await ask(field.label, field.secret)
      }
      process.stderr.write(setup.save(action, fields)
        ? '账号设置已写入本机。运行中的伴侣重启后读取新设置。\n'
        : '没有填写新的设置。\n')
    })
  } finally {
    await setup.close()
  }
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
    case 'accounts':
      await cmdAccounts(rest)
      break
    case 'dashboard':
      await cmdDashboard(rest)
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
    case '--version':
      process.stdout.write(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version + '\n')
      break
    default:
      process.stdout.write(
        [
          'DeepSeek Space — Living Multi-Platform AI Companion on DeepSeek Harness',
          '',
          '用法:',
          `  ${cliUsage('daemon')}  启动伴侣守护进程`,
          `  ${cliUsage('accounts', 'web')}  启动本机账号面板`,
          `  ${cliUsage('accounts', 'qq')}  填写 QQ 账号设置`,
          `  ${cliUsage('dashboard')}  启动本机状态监控面板`,
          `  ${cliUsage('web')}  启动 DeepSeek Harness Web UI`,
          `  ${cliUsage('login', '<platform>')}  打开 Chrome 扫码登录（bilibili | douyin | qq）`,
          `  ${cliUsage('roam', '<platform>')}  单次测试漫游指定平台`,
          `  ${cliUsage('doctor')}  检查运行环境与平台状态`,
          '',
        ].join('\n'),
      )
  }
}

main().catch((err) => {
  logger.error('Fatal CLI error', err)
  process.exit(1)
})
