import { execFile, execFileSync, spawn, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { createConnection } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import { readAccountSettings } from './account-settings.js'

const MANAGED_LABEL = 'io.deepseek-space.managed=napcat'
const DEFAULT_IMAGE = 'ghcr.io/napneko/nodenapcat@sha256:43e600211bc1ab273e9b2fc68776359d6cfbf03f99ba0f7cf52f3c99add51316'
const runCommand = promisify(execFile)

function containerName(configPath: string): string {
  const id = createHash('sha256').update(path.resolve(configPath)).digest('hex').slice(0, 12)
  return `deepseek-space-napcat-${id}`
}

export function prepareNapCatState(configPath: string, container = false) {
  const stateDir = path.join(path.dirname(configPath), '.accounts', path.basename(configPath), container ? 'napcat-docker' : 'napcat-local')
  const configDir = path.join(stateDir, 'config')
  const home = path.join(stateDir, 'home')
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const host = container ? '0.0.0.0' : '127.0.0.1'
  const tokenFile = path.join(configDir, 'webui.json')
  const oneBotFile = path.join(configDir, 'onebot11.json')
  const seed = (file: string, config: object) => {
    try {
      fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  seed(tokenFile, {
    host, port: 6099, token: randomBytes(24).toString('base64url'),
    ...(!container ? { accessControlMode: 'whitelist', ipWhitelist: ['127.0.0.1'] } : {}),
  })
  seed(oneBotFile, {
    network: {
      httpServers: [], httpClients: [], httpSseServers: [], websocketClients: [], plugins: [],
      websocketServers: [{
        name: 'DeepSeek Space', enable: true, host, port: 3001,
        messagePostFormat: 'array', reportSelfMessage: false, token: randomBytes(24).toString('base64url'),
      }],
    },
  })
  const web = JSON.parse(fs.readFileSync(tokenFile, 'utf8')) as { host?: string; port?: number; token?: string }
  const bridge = (JSON.parse(fs.readFileSync(oneBotFile, 'utf8')) as {
    network?: { websocketServers?: { host?: string; port?: number; token?: string; enable?: boolean }[] }
  }).network?.websocketServers?.[0]
  if (web.host !== host || web.port !== 6099 || !web.token || !bridge?.enable || bridge.host !== host || bridge.port !== 3001 || !bridge.token) {
    throw new Error('请核对本机 NapCat 的监听地址、端口和访问令牌。')
  }
  return { stateDir, configDir, tokenFile, accessToken: bridge.token, wsUrl: 'ws://127.0.0.1:3001', webUi: 'http://127.0.0.1:6099/webui/' }
}

export function deployLocalNapCat(
  configPath: string,
  image = DEFAULT_IMAGE,
  run: (file: string, args: string[], options: ExecFileSyncOptionsWithStringEncoding) => string = execFileSync,
) {
  if (!/^[\w][\w.\-/:@]{0,254}$/.test(image)) throw new Error('请输入已导入本机的可信 NapCat 镜像名称。')
  const docker = (args: string[]) => run('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  try {
    docker(['version', '--format', '{{.Server.Version}}'])
  } catch {
    throw new Error('本机没有可用的 Docker 服务。可以接入已部署的 NapCat 或使用官方 QQ Bot。')
  }
  const name = containerName(configPath)
  const existing = docker(['ps', '-a', '--filter', `name=^${name}$`, '--filter', `label=${MANAGED_LABEL}`, '--format', '{{.Names}}']).trim()
  const state = prepareNapCatState(configPath, true)
  if (existing === name) {
    docker(['start', name])
  } else {
    try {
      docker(['image', 'inspect', image])
    } catch {
      if (image !== DEFAULT_IMAGE) throw new Error('本机没有这个 NapCat 镜像。请先导入你信任的镜像。')
      try { docker(['pull', image]) } catch { throw new Error('下载锁定版本的 NapCat 镜像失败。') }
    }
    try {
      docker([
        'run', '-d', '--pull=never', '--name', name, '--label', MANAGED_LABEL, '--restart', 'no', '--init',
        '--entrypoint', '/usr/local/bin/node',
        '-p', '127.0.0.1:6099:6099', '-p', '127.0.0.1:3001:3001',
        '-v', `${name}-home:/root`, '-v', `${state.configDir}:/app/napcat/config`, image, '/app/load.cjs',
      ])
    } catch {
      throw new Error('NapCat 容器启动失败。请检查 Docker 和本机 6099、3001 两个端口。')
    }
  }
  return state
}

export async function startBundledNapCat(configPath: string, nativeLauncher: string): Promise<void> {
  const qq = readAccountSettings(configPath, 'qq')
  if (!qq.managedNapCat || qq.mode !== 'onebot_v11' || qq.onebotWsUrl !== 'ws://127.0.0.1:3001/') return
  if (qq.managedNapCat === 'docker') {
    await runCommand('docker', ['start', containerName(configPath)], { timeout: 10_000, windowsHide: true })
    return
  }
  if (qq.managedNapCat !== 'bubblewrap' || process.platform !== 'linux') return
  const alreadyListening = await new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port: 6099 })
    socket.setTimeout(750, () => socket.destroy())
    socket.once('connect', () => { resolve(true); socket.destroy() })
    socket.once('error', () => resolve(false))
    socket.once('close', () => resolve(false))
  })
  if (alreadyListening) return
  const { stateDir } = prepareNapCatState(configPath)
  const rootfs = path.join(path.dirname(configPath), 'data', 'napcat', 'rootfs')
  if (!fs.existsSync(path.join(rootfs, 'app', 'load.cjs'))) throw new Error('找不到已安装的 NapCat 文件。')
  await new Promise<void>((resolve, reject) => {
    const child = spawn('/bin/sh', [nativeLauncher, rootfs, stateDir], { detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}
