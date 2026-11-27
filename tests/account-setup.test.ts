import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { Context } from '@deepseek-ai/cordis'
import { SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import * as persistencePlugin from '@deepseek-ai/dsh-session-persistence-jsonl'
import { AccountSetup } from '../src/accounts/account-setup.js'
import { loadAccountOverlay } from '../src/accounts/account-overlay.js'
import { startAccountServer } from '../src/accounts/account-server.js'
import { completeQqPairing, issueQqPairing, issueQqPanelGrant, loadAccountPanelToken, readDialogueSending, saveAccountSettings, setDialogueSending, setOneBotBridge } from '../src/accounts/account-settings.js'
import { deployLocalNapCat, startBundledNapCat } from '../src/accounts/napcat-deployment.js'
import { loadAppConfig } from '../src/config.js'
import { HarnessDialogues, dialogueMessages } from '../src/accounts/harness-dialogues.js'
import { WeixinBinding } from '../src/accounts/weixin-binding.js'

describe('local account setup', () => {
  let dir: string
  let close: (() => Promise<void>) | undefined

  afterEach(async () => {
    vi.unstubAllEnvs()
    await close?.()
    close = undefined
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  function fixture() {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-accounts-'))
    const config = path.join(dir, 'config.yaml')
    fs.writeFileSync(config, `
persona:
  file: "${path.resolve('persona.example.yaml')}"
owner:
  channels:
    qq: "10086"
    bilibiliUid: "998877"
dsh:
  dshHome: "${dir}/harness"
platforms:
  qq:
    onebotHttpUrl: ""
    onebotWsUrl: ""
`)
    return config
  }

  it('keeps the Douyin browser open through the SMS step and saves only after the user confirms', async () => {
    let cookie = false
    let sms = false
    let url = 'https://www.douyin.com/'
    let closed = false
    const page = {
      goto: vi.fn(),
      title: vi.fn(async () => '抖音'),
      url: () => url,
      context: () => ({ cookies: async () => cookie ? [{ name: 'sessionid', value: 'temporary', expires: -1 }] : [] }),
      getByText: (text: string | RegExp) => ({
        first: () => ({ click: async () => undefined, isVisible: async () => text instanceof RegExp && sms }),
      }),
      locator: () => ({
        first: () => ({
          isVisible: async () => !sms, boundingBox: async () => ({ width: 128, height: 128 }),
          evaluate: async () => true, screenshot: async () => Buffer.from('qr'),
        }),
      }),
    }
    const setup = new AccountSetup(fixture(), {
      withPage: async (_platform: unknown, work: (page: unknown) => Promise<unknown>) => {
        const result = await work(page)
        closed = true
        return result
      },
      closeAll: async () => undefined,
    } as never)
    try {
      expect(setup.startRemoteLogin('douyin')).toBe(true)
      await vi.waitFor(() => expect(setup.status().douyin.login).toBe('scan'))
      expect(setup.confirmDouyinLogin()).toBe(false)
      cookie = true
      sms = true
      url = 'https://sso.douyin.com/verify'
      await vi.waitFor(() => expect(setup.status().douyin.login).toBe('verifying'), { timeout: 3000 })
      expect(setup.loginQr('douyin')).toBeUndefined()
      expect(closed).toBe(false)
      expect(setup.confirmDouyinLogin()).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 1700))
      expect(closed).toBe(false)
      sms = false
      url = 'https://www.douyin.com/'
      await vi.waitFor(() => expect(setup.status().douyin.login).toBe('saved'), { timeout: 3000 })
      expect(closed).toBe(true)
    } finally {
      await setup.close()
    }
  }, 10000)

  it('connects a chosen external OneBot without forwarding another bridge credential', () => {
    const config = fixture()
    saveAccountSettings(config, 'qq', { onebotHttpUrl: 'http://127.0.0.1:3000', onebotAccessToken: 'old-token' })
    expect(() => setOneBotBridge(config, 'ws://bridge.example.test/ws', 'new-token')).toThrow('wss://')
    expect(() => setOneBotBridge(config, 'wss://bridge.example.test/ws?token=private')).toThrow('不含账号')
    setOneBotBridge(config, 'ws://bridge.example.test/ws')
    expect(loadAppConfig(config).platforms.qq).toMatchObject({
      mode: 'onebot_v11', onebotWsUrl: 'ws://bridge.example.test/ws', onebotAccessToken: '',
      onebotHttpUrl: '', onebotReverseWsPort: 0,
    })
    expect(JSON.stringify(new AccountSetup(config).status())).not.toContain('bridge.example.test')
    setOneBotBridge(config, 'wss://bridge.example.test/ws', 'new-token')
    expect(loadAppConfig(config).platforms.qq.onebotAccessToken).toBe('new-token')
  })

  it('ends a stalled browser check and allows the next attempt', async () => {
    const cookie = { name: 'sessionid', value: 'synthetic', expires: -1 }
    const getCookies = vi.fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce([cookie])
    const setup = new AccountSetup(fixture(), { getCookies, closeAll: vi.fn() } as never)
    vi.useFakeTimers()
    try {
      const pending = setup.verify('douyin')
      expect(setup.status().douyin.login).toBe('checking')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await pending).toBe('timeout')
      expect(getCookies.mock.calls[0]?.[2]?.aborted).toBe(true)
      expect(await setup.verify('douyin')).toBe('saved')
    } finally {
      vi.useRealTimers()
      await setup.close()
    }
  })

  it('loads login status on first view without starting a browser for an empty profile', async () => {
    const getCookies = vi.fn(async () => [{ name: 'sessionid', value: 'synthetic', expires: -1 }])
    const setup = new AccountSetup(fixture(), {
      hasProfileData: (platform: string) => platform === 'douyin', getCookies, closeAll: vi.fn(),
    } as never)
    try {
      await vi.waitFor(async () => {
        const state = await setup.liveStatus()
        expect(state.douyin.login).toBe('saved')
        expect(state.bilibili.login).toBe('missing')
      })
      expect(getCookies).toHaveBeenCalledTimes(1)
      expect(getCookies.mock.calls[0]?.[3]).toBe(true)
    } finally { await setup.close() }
  })

  it('reads actual OneBot status and accepts bounded panel settings without exposing credentials', async () => {
    const config = fixture()
    const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>((resolve) => ws.once('listening', () => resolve()))
    const address = ws.address()
    if (!address || typeof address === 'string') throw new Error('test WS address missing')
    const endpoint = 'ws://127.0.0.1:' + address.port
    setOneBotBridge(config, endpoint, 'synthetic-onebot-token')
    ws.on('connection', (socket) => socket.on('message', (frame) => {
      const message = JSON.parse(frame.toString())
      expect(message.action).toBe('get_login_info')
      socket.send(JSON.stringify({ retcode: 0, echo: message.echo, data: { user_id: 987654321 } }))
    }))
    const panelToken = 'synthetic-panel-access-token'
    const panel = await startAccountServer(new AccountSetup(config), { port: 0, token: panelToken })
    close = async () => {
      await panel.close()
      for (const client of ws.clients) client.terminate()
      await new Promise<void>((resolve) => ws.close(() => resolve()))
    }
    const authorization = 'Basic ' + Buffer.from('accounts:' + panelToken).toString('base64')
    const get = (route: string) => fetch(panel.url + route, { headers: { authorization } })
    const post = (route: string, body: object, origin = panel.url) => fetch(panel.url + route, {
      method: 'POST', headers: { authorization, origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const status = await (await get('/api/accounts')).text()
    expect(status).not.toContain('synthetic-onebot-token')
    expect(status).not.toContain('987654321')
    expect(JSON.parse(status).qq).toMatchObject({ connection: 'online', oneBotAddress: endpoint + '/' })
    expect((await post('/api/accounts/bilibili/contact', { ownerUid: '282828' }, 'https://outside.invalid')).status).toBe(403)
    expect((await post('/api/accounts/bilibili/contact', { ownerUid: '282828' })).status).toBe(200)
    expect((await post('/api/accounts/douyin/contact', { ownerUid: 'douyin-test', ownerName: '测试' })).status).toBe(200)
    expect(loadAppConfig(config).owner.channels).toMatchObject({ bilibiliUid: '282828', douyinUid: 'douyin-test' })
    expect((await post('/api/accounts/qq/contact', { onebotWsUrl: 'wss://outside.invalid' })).status).toBe(400)
    expect((await post('/api/accounts/qq/contact', { onebotAccessToken: 'replacement' })).status).toBe(400)
    expect((await (await post('/api/accounts/qq/contact', { onebotWsUrl: endpoint })).json()).tokenCleared).toBe(false)
    const changed = await post('/api/accounts/qq/contact', { onebotWsUrl: endpoint + '/new' })
    expect((await changed.json()).tokenCleared).toBe(true)
    expect(loadAppConfig(config).platforms.qq.onebotAccessToken).toBe('')

    const memory = await post('/api/memories', { content: '周末写游戏剧本', category: '事实', importance: 7, tags: '月港' })
    expect(memory.status).toBe(201)
    const { id, updatedAt } = (await memory.json()).memory
    const query = '/api/memories?q=' + encodeURIComponent('月港')
    expect((await (await get(query)).json()).memories).toHaveLength(1)
    const stale = await post('/api/memories/' + id + '/edit', {
      content: '过时编辑', category: '事实', importance: 6, tags: '旧标签', updatedAt: 'stale',
    })
    expect(stale.status).toBe(400)
    const edited = await post('/api/memories/' + id + '/edit', {
      content: '下周写剧本', category: '计划', importance: 8, tags: '安排', updatedAt,
    })
    expect(edited.status).toBe(200)
    const updated = (await edited.json()).memory
    expect(updated).toMatchObject({ content: '下周写剧本', category: '计划', importance: 8, tags: ['安排'] })
    expect((await (await get(query)).json()).memories).toHaveLength(0)
    expect((await (await get('/api/memories?q=' + encodeURIComponent('安排'))).json()).memories).toHaveLength(1)
    expect((await post('/api/memories/' + updated.id + '/delete', {})).status).toBe(200)
    expect((await (await get('/api/memories')).json()).memories).toHaveLength(0)
    expect((await post('/api/companion/laya', { enabled: false, timeoutMs: 1200 })).status).toBe(200)
    expect(loadAppConfig(config).system1).toMatchObject({ provider: 'heuristic', timeoutMs: 1200 })
    expect((await post('/api/companion/speech', {
      enabled: true, replyWithVoice: true, provider: 'deepseek', apiKey: 'synthetic-speech-token',
    })).status).toBe(200)
    const preference = await (await get('/api/companion')).text()
    expect(preference).not.toContain('synthetic-speech-token')
    expect(JSON.parse(preference).speech).toMatchObject({ provider: 'deepseek', keyConfigured: true })
    expect((await post('/api/companion/model-key', { apiKey: 'synthetic-model-token' })).status).toBe(200)
    const model = await (await get('/api/companion')).text()
    expect(model).not.toContain('synthetic-model-token')
    expect(JSON.parse(model).model.keyConfigured).toBe(true)
    expect(loadAppConfig(config).dsh.deepSeekApiKey).toBe('synthetic-model-token')
  })

  it('uses a local trusted NapCat image and publishes its interfaces only on loopback', () => {
    const config = fixture()
    const docker = vi.fn((_docker: string, args: string[]) => args[0] === 'run' ? 'container' : '')
    const deployment = deployLocalNapCat(config, 'local/napcat:trusted', docker)
    const args = docker.mock.calls.at(-1)?.[1] ?? []
    expect(args).toContain('--pull=never')
    expect(args).toContain('127.0.0.1:6099:6099')
    expect(args).toContain('127.0.0.1:3001:3001')
    expect(deployment.wsUrl).toBe('ws://127.0.0.1:3001')
    expect(fs.statSync(deployment.tokenFile).mode & 0o777).toBe(0o600)
    expect(JSON.parse(fs.readFileSync(deployment.tokenFile, 'utf8')).token).toMatch(/^[a-zA-Z\d_-]{32}$/)
    expect(deployment.accessToken).toMatch(/^[a-zA-Z\d_-]{32}$/)
  })

  it.skipIf(process.platform === 'win32')('starts bundled NapCat on launch while leaving external and official modes alone', async () => {
    const config = fixture()
    const trace = path.join(dir, 'docker-start')
    fs.writeFileSync(path.join(dir, 'docker'), '#!/bin/sh\nprintf "%s\\n" "$@" >> "$NAPCAT_TEST_TRACE"\n', { mode: 0o700 })
    vi.stubEnv('NAPCAT_TEST_TRACE', trace)
    vi.stubEnv('PATH', dir + path.delimiter + process.env.PATH)
    setOneBotBridge(config, 'ws://127.0.0.1:3001', 'local-test-token', 'docker')
    await startBundledNapCat(config, 'unused-local-launcher')
    const start = fs.readFileSync(trace, 'utf8')
    expect(start).toMatch(/^start\ndeepseek-space-napcat-[a-f0-9]{12}\n$/)
    saveAccountSettings(config, 'qq', { mode: 'official_v2' })
    await startBundledNapCat(config, 'unused-local-launcher')
    setOneBotBridge(config, 'wss://bridge.example.test')
    await startBundledNapCat(config, 'unused-local-launcher')
    expect(fs.readFileSync(trace, 'utf8')).toBe(start)
  })

  it('shares account settings with the daemon config, preserves omitted fields and keeps profiles separate', () => {
    const config = fixture()
    expect(loadAppConfig(config).owner.channels.qq).toBe('10086')
    expect(saveAccountSettings(config, 'qq', { ownerId: '20000', onebotAccessToken: 'synthetic-token' })).toBe(true)
    expect(saveAccountSettings(config, 'qq', { onebotHttpUrl: 'http://127.0.0.1:3000', ownerId: '' })).toBe(true)
    expect(saveAccountSettings(config, 'bilibili', { ownerUid: '900009' })).toBe(true)
    const result = loadAppConfig(config)
    expect(result.owner.channels).toMatchObject({ qq: '20000', bilibiliUid: '900009' })
    expect(result.platforms.qq).toMatchObject({ onebotAccessToken: 'synthetic-token', onebotHttpUrl: 'http://127.0.0.1:3000' })
    expect(fs.statSync(path.join(dir, '.accounts', 'config.yaml', 'qq.json')).mode & 0o777).toBe(0o600)
    const alternate = path.join(dir, 'another.yaml')
    fs.copyFileSync(config, alternate)
    expect(loadAppConfig(alternate).owner.channels.qq).toBe('10086')
    expect(() => saveAccountSettings(config, 'qq', { onebotHttpUrl: 'https://remote.invalid' })).toThrow('本机')
    expect(() => saveAccountSettings(config, 'qq', { secret: 'not-an-allowed-field' })).toThrow('无效字段')
    expect(loadAppConfig(config).platforms.qq.onebotAccessToken).toBe('synthetic-token')
    const access = loadAccountPanelToken(config)
    expect(access.token).toHaveLength(43)
    expect(loadAccountPanelToken(config)).toEqual(access)
    expect(fs.statSync(access.file!).mode & 0o777).toBe(0o600)
    expect(() => loadAccountPanelToken(config, 'too-short')).toThrow('24')
    expect(() => loadAccountOverlay('0.0.0.0')).toThrow('私有虚拟 IPv4')
    expect(() => loadAccountOverlay('203.0.113.1')).toThrow('私有虚拟 IPv4')
  })

  it('serves only a local account panel and never returns saved credentials', async () => {
    const config = fixture()
    const loginGate = Promise.withResolvers<void>()
    const stopBrowser = vi.fn(async () => { loginGate.resolve() })
    const browser = {
      openForLogin: vi.fn(() => loginGate.promise),
      getCookies: vi.fn(async () => [
        { name: 'SESSDATA', value: 'synthetic-private-cookie', expires: -1 },
        { name: 'bili_jct', value: 'synthetic-csrf-cookie', expires: -1 },
      ]),
      closeAll: stopBrowser,
    }
    const setup = new AccountSetup(config, browser as never)
    const accessToken = 'synthetic-panel-access-token'
    const authorization = 'Basic ' + Buffer.from('accounts:' + accessToken).toString('base64')
    const server = await startAccountServer(setup, { port: 0, token: accessToken, dialogues: new HarnessDialogues(config, dir) })
    close = server.close
    const base = server.url
    const post = (url: string, fields: object, origin = base) => fetch(base + url, {
      method: 'POST', headers: { 'content-type': 'application/json', origin, authorization },
      body: JSON.stringify(fields),
    })

    const unauthenticated = await fetch(base)
    expect(unauthenticated.status).toBe(401)
    expect(unauthenticated.headers.get('www-authenticate')).toContain('Basic')
    expect((await fetch(base + '/api/accounts')).status).toBe(401)
    expect((await fetch(base + '/api/accounts/qq/save', { method: 'POST' })).status).toBe(401)
    expect((await fetch(base, { headers: { authorization: 'Basic ' + Buffer.from('accounts:wrong').toString('base64') } })).status).toBe(401)
    const page = await fetch(base, { headers: { authorization } })
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const html = await page.text()
    expect(html).toContain('账号绑定')
    expect(html).toContain('type="password"')
    expect(html).toContain('method="post"')
    expect(html).toContain('个人微信 · ClawBot')
    expect(html).toContain('npm run accounts -- dialogues on')
    expect(html).toContain('id="harness-dialogues"')
    expect(html).toContain('npm run accounts -- pair-qq')
    expect(html).toContain('<fieldset disabled aria-label="仅终端可以修改">')
    const unexpectedHostStatus = await new Promise<number | undefined>((resolve, reject) => {
      const request = http.get(base + '/api/accounts', { headers: { host: 'outside.example', authorization } }, (response) => {
        response.resume()
        resolve(response.statusCode)
      })
      request.on('error', reject)
    })
    expect(unexpectedHostStatus).toBe(403)
    expect((await post('/api/accounts/qq/save', { ownerId: '20000' }, 'https://outside.example')).status).toBe(403)
    expect(loadAppConfig(config).owner.channels.qq).toBe('10086')
    expect((await post('/api/accounts/qq/save', { ownerId: '20000', onebotAccessToken: 'synthetic-private-token' })).status).toBe(403)
    expect((await post('/api/accounts/qq/pair', {})).status).toBe(403)
    expect((await post('/api/preferences', { mode: 'slow', dialogueSending: true })).status).toBe(400)
    expect((await post('/api/preferences', { mode: 'instant' }, 'https://outside.example')).status).toBe(403)
    expect((await post('/api/preferences', { inboundDebounceMs: 2001 })).status).toBe(400)
    expect(loadAppConfig(config).rhythm.mode).toBe('natural')
    expect((await post('/api/preferences', { mode: 'slow', typingEnabled: false, inboundDebounceMs: 1100 })).status).toBe(200)
    expect(loadAppConfig(config).rhythm).toMatchObject({ mode: 'slow', typingEnabled: false, inboundDebounceMs: 1100 })
    expect((await (await fetch(base + '/api/dialogues', { headers: { authorization } })).json())).toEqual({ sessions: [], sendEnabled: false })
    expect((await post('/api/dialogues/synthetic', { text: '外部文字' })).status).toBe(403)
    expect(readDialogueSending(config).enabled).toBe(false)
    setDialogueSending(config, true)
    expect((await post('/api/dialogues/synthetic', { text: ' /help' })).status).toBe(400)
    expect((await post('/api/dialogues/synthetic', { text: '!echo example' })).status).toBe(400)
    setDialogueSending(config, false)
    saveAccountSettings(config, 'qq', { ownerId: '20000', onebotAccessToken: 'synthetic-private-token' })
    expect((await post('/api/accounts/qq/login', {})).status).toBe(400)
    expect((await post('/api/accounts/bilibili/login', {})).status).toBe(202)
    expect((await post('/api/accounts/bilibili/login', {})).status).toBe(409)
    expect(await (await post('/api/accounts/bilibili/verify', {})).json()).toEqual({ login: 'opening' })
    loginGate.resolve()
    await vi.waitFor(() => expect(setup.status().bilibili.login).toBe('closed'))
    expect(await (await post('/api/accounts/bilibili/verify', {})).json()).toEqual({ login: 'saved' })
    expect(await (await post('/api/accounts/douyin/verify', {})).json()).toEqual({ login: 'missing' })
    const state = await fetch(base + '/api/accounts', { headers: { authorization } })
    expect(state.headers.get('cache-control')).toBe('no-store')
    const serialized = await state.text()
    expect(serialized).not.toContain('synthetic-')
    expect(serialized).not.toContain('20000')
    expect(JSON.parse(serialized)).toMatchObject({
      qq: { ownerConfigured: true, tokenConfigured: true },
      bilibili: { login: 'saved' },
      wechat: { authorized: false },
    })
  })

  it('keeps the QQ official identifier scoped to the app and consumes each pairing code once', () => {
    const config = fixture()
    saveAccountSettings(config, 'qq', { mode: 'official_v2', officialAppId: 'fake-app', officialClientSecret: 'fake-secret', officialWebhookPort: '8123' })
    expect(loadAppConfig(config).owner.channels.qq).toBe('')
    const now = 1700000000000
    const { message } = issueQqPairing(config, 'fake-app', now)
    expect(completeQqPairing(config, 'another-app', message, 'official_user', now)).toBe(false)
    expect(completeQqPairing(config, 'fake-app', message, 'official_user', now + 300_000)).toBe(false)
    expect(completeQqPairing(config, 'fake-app', message, 'official_user', now + 1)).toBe(true)
    expect(completeQqPairing(config, 'fake-app', message, 'wrong_user', now + 2)).toBe(false)
    expect(loadAppConfig(config).owner.channels.qq).toBe('official_user')
    saveAccountSettings(config, 'qq', { mode: 'onebot_v11' })
    expect(loadAppConfig(config).owner.channels.qq).toBe('10086')
  })

  it('requires a terminal grant for write-only QQ settings and official pairing', async () => {
    const config = fixture()
    const token = 'synthetic-panel-access-token'
    const authorization = 'Basic ' + Buffer.from('accounts:' + token).toString('base64')
    const panel = await startAccountServer(new AccountSetup(config), { port: 0, token })
    close = panel.close
    const post = (action: string, body: object, headers: Record<string, string> = {}) =>
      fetch(panel.url + '/api/accounts/qq/' + action, {
        method: 'POST', headers: { origin: panel.url, 'content-type': 'application/json', authorization, ...headers },
        body: JSON.stringify(body),
      })
    const get = (route: string) => fetch(panel.url + route, { headers: { authorization } }).then((response) => response.text())
    const oldGrant = issueQqPanelGrant(config, Date.now() - 11 * 60_000)
    expect((await post('save', { setupCode: oldGrant, ownerId: '87654321' })).status).toBe(403)
    const grant = issueQqPanelGrant(config)
    const oneBot = { setupCode: grant, ownerId: '87654321', onebotAccessToken: 'synthetic-private-onebot' }
    expect((await post('save', oneBot, { authorization: '' })).status).toBe(401)
    expect((await post('save', oneBot, { origin: 'https://outside.invalid' })).status).toBe(403)
    expect((await post('save', { ...oneBot, officialOwnerId: 'synthetic-openid' })).status).toBe(400)
    expect((await post('save', { ...oneBot, onebotWsUrl: 'wss://nonlocal.invalid/ws' })).status).toBe(400)
    expect(loadAppConfig(config).owner.channels.qq).toBe('10086')
    const saved = await post('save', oneBot)
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ saved: true })
    expect(loadAppConfig(config).owner.channels.qq).toBe(oneBot.ownerId)
    expect(loadAppConfig(config).platforms.qq.onebotAccessToken).toBe(oneBot.onebotAccessToken)
    expect((await post('save', oneBot)).status).toBe(403)
    expect((await post('pair', { setupCode: grant })).status).toBe(403)

    const official = { mode: 'official_v2', officialAppId: 'synthetic-app-id', officialClientSecret: 'synthetic-private-app-secret', officialWebhookPort: '3003' }
    expect((await post('save', { ...official, setupCode: issueQqPanelGrant(config) })).status).toBe(200)
    const pairGrant = issueQqPanelGrant(config)
    const paired = await post('pair', { setupCode: pairGrant })
    expect(paired.status).toBe(200)
    expect(await paired.json()).toMatchObject({ message: /^绑定 [a-f0-9]{24}$/ })
    expect((await post('pair', { setupCode: pairGrant })).status).toBe(403)
    const accounts = await get('/api/accounts')
    expect(JSON.parse(accounts).qq).toMatchObject({ mode: 'official_v2', officialReady: true, ownerConfigured: false })
    const page = await get('/')
    expect(page).toContain('qq-panel-code')
    expect(page).toContain('id="qq-fields" disabled')
    for (const privateValue of [oneBot.ownerId, oneBot.onebotAccessToken, official.officialAppId, official.officialClientSecret, pairGrant]) {
      expect(accounts).not.toContain(privateValue)
      expect(page).not.toContain(privateValue)
    }
    expect(readDialogueSending(config).enabled).toBe(false)
  })

  it('exposes only visible user and assistant text from Harness events', () => {
    const text = (value: string) => [{ type: 'text', text: value }]
    const user = (seq: number, value: string, kind = 'user') => ({ seq, type: 'user/message', data: { role: 'user', source: { kind }, content: text(value) } })
    const assistant = (seq: number, value: string) => ({ seq, type: 'assistant/message', data: {
      message: { role: 'assistant', content: [...text(value), { type: 'reasoning', text: '内部思考' }] },
    } })
    expect(dialogueMessages([
      user(1, '自然回应当前主人的私聊。\n{"message":{"text":"你在吗"},"memories":["隐私"]}'),
      assistant(2, '在的'), { seq: 3, type: 'turn/start' }, user(4, '[夜间复盘] 内部数据'),
      assistant(5, '内部答复'), { seq: 6, type: 'turn/start' }, user(7, '内部事件', 'system'), user(8, '你好'),
    ] as never)).toEqual([
      { seq: 1, role: 'user', text: '你在吗' }, { seq: 2, role: 'assistant', text: '在的' }, { seq: 8, role: 'user', text: '你好' },
    ])
  })

  it('accepts an official WeChat confirmation and never exposes its token in status', async () => {
    const config = fixture()
    const request = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith('get_bot_qrcode')) return Response.json({ qrcode: 'synthetic-id', qrcode_img_content: 'https://weixin.qq.com/synthetic-qr' })
      if (!url.searchParams.has('verify_code')) return Response.json({ status: 'need_verifycode' })
      expect(url.searchParams.get('verify_code')).toBe('123456')
      return Response.json({ status: 'confirmed', bot_token: 'synthetic-weixin-token', ilink_bot_id: 'bot-id', ilink_user_id: 'user-id' })
    })
    const binding = new WeixinBinding(config, request as unknown as typeof fetch)
    expect(binding.start()).toBe(true)
    await vi.waitFor(() => expect(binding.status().login).toBe('pin'))
    expect(binding.qr()?.subarray(0, 8)).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'))
    expect(binding.submitPin('abcdef')).toBe(false)
    expect(binding.submitPin('123456')).toBe(true)
    await vi.waitFor(() => expect(binding.status().authorized).toBe(true), { timeout: 3000 })
    expect(binding.start()).toBe(false)
    expect(JSON.stringify(binding.status())).not.toContain('synthetic-weixin-token')
    const file = path.join(dir, '.accounts', 'config.yaml', 'weixin-authorization.json')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })

  it('continues a synthetic Harness session through the account HTTP entry without exposing tools or changing the original', async () => {
    const config = fixture()
    const context = new Context()
    const fiber = context.plugin(persistencePlugin, { root: path.join(dir, 'harness/sessions'), compression: 'zstd' })
    await fiber.await()
    const storage = context.sessionPersistence
    const create = (id: string, cwd: string) => storage.create({
      version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: Date.now(), cwd, isSeeded: false,
    })
    const original = await create('panel-fixture', dir)
    const outside = await create('other-workspace', path.join(dir, 'somewhere-else'))
    const time = Date.now()
    await original.append([{
      seq: 0, time, type: 'user/message', surfaceOp: 'append',
      data: { id: 'fixture-input', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '面板原会话文字' }], createdAt: time },
    }] as never)
    await original.flush()
    await outside.flush()
    const modelInputs: Record<string, unknown>[] = []
    const mockModel = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      modelInputs.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const events = [
        { type: 'message_start', message: { usage: { input_tokens: 20 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '模拟文字回复' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
      ]
      res.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''))
    })
    const dialogues = new HarnessDialogues(config, dir)
    let panel: Awaited<ReturnType<typeof startAccountServer>> | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        mockModel.once('error', reject)
        mockModel.listen(0, '127.0.0.1', resolve)
      })
      const mockAddress = mockModel.address() as { port: number }
      vi.stubEnv('DEEPSEEK_BASE_URL', `http://127.0.0.1:${mockAddress.port}`)
      vi.stubEnv('DEEPSEEK_API_KEY', 'synthetic-only')
      const token = 'synthetic-panel-access-token'
      panel = await startAccountServer(new AccountSetup(config), { token, port: 0, dialogues })
      const authorization = 'Basic ' + Buffer.from('accounts:' + token).toString('base64')
      const post = (id: string) => fetch(`${panel!.url}/api/dialogues/${id}`, {
        method: 'POST', headers: { authorization, origin: panel!.url, 'content-type': 'application/json' },
        body: JSON.stringify({ text: '远程续聊请求' }),
      })
      const list = await fetch(panel.url + '/api/dialogues', { headers: { authorization } })
      expect(await list.json()).toMatchObject({ sessions: [{ id: 'panel-fixture', title: '面板原会话文字' }], sendEnabled: false })
      const found = await fetch(panel.url + '/api/dialogues/panel-fixture?q=' + encodeURIComponent('原会话'), { headers: { authorization } })
      expect(await found.json()).toMatchObject({ matchingCount: 1, messages: [{ time, text: '面板原会话文字' }] })
      const missing = await fetch(panel.url + '/api/dialogues/panel-fixture?q=not-visible', { headers: { authorization } })
      expect(await missing.json()).toMatchObject({ matchingCount: 0, messages: [] })
      expect((await post('panel-fixture')).status).toBe(403)
      setDialogueSending(config, true)
      expect((await post('other-workspace')).status).toBe(404)
      const sent = await post('panel-fixture')
      expect(await sent.json()).toEqual({ sent: true })
      expect(modelInputs).toHaveLength(1)
      expect(modelInputs[0]?.tools ?? []).toEqual([])
      expect(JSON.stringify(modelInputs[0]?.messages)).toContain('面板原会话文字')
      expect(await dialogues.messages('panel-fixture')).toMatchObject({
        messages: [{ text: '面板原会话文字' }], continuation: [{ user: '远程续聊请求', assistant: '模拟文字回复' }],
      })
      expect((await original.read()).events).toHaveLength(1)
    } finally {
      if (panel) await panel.close()
      else await dialogues.close()
      mockModel.closeAllConnections()
      await new Promise<void>((resolve) => mockModel.close(() => resolve()))
      await original.close()
      await outside.close()
      await fiber.dispose()
    }
  }, 35_000)
})
