import crypto from 'node:crypto'
import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import {
  deriveOfficialEd25519Keys,
  parseOneBotMessage,
  QQAdapter,
  signOfficialValidation,
  verifyOfficialWebhookSignature,
} from '../src/platforms/qq-adapter.js'
import type { InboundSocialEvent } from '../src/types.js'
import { createTestConfig } from './fixtures.js'

describe('QQAdapter', () => {
  it('parses both array segments and CQ string OneBot messages', () => {
    expect(
      parseOneBotMessage([
        { type: 'text', data: { text: '在吗' } },
        { type: 'image', data: { url: 'https://img.example/a.png' } },
      ]),
    ).toEqual({
      text: '在吗',
      imageUrls: ['https://img.example/a.png'],
    })

    expect(
      parseOneBotMessage('快看这个 [CQ:image,file=a.jpg,url=https://img.example/b.png] 哈哈'),
    ).toEqual({
      text: '快看这个  哈哈',
      imageUrls: ['https://img.example/b.png'],
    })

    expect(
      parseOneBotMessage([
        {
          type: 'json',
          data: {
            data: JSON.stringify({
              prompt: '[QQ小程序]哔哩哔哩',
              meta: {
                detail_1: {
                  desc: '超好玩的独立游戏实况',
                  qqdocurl: 'https://www.bilibili.com/video/BV1xx411c7mD',
                },
              },
            }),
          },
        },
      ]),
    ).toEqual({
      text: '[分享卡片] 超好玩的独立游戏实况 https://www.bilibili.com/video/BV1xx411c7mD',
      authoredText: '',
      imageUrls: [],
    })
  })

  it('strictly accepts private messages from owner and ignores group chats', async () => {
    const cfg = createTestConfig(os.tmpdir())
    const received: InboundSocialEvent[] = []
    const adapter = new QQAdapter(cfg, { listenInbound: false })
    await adapter.start((event) => {
      received.push(event)
    })

    // Group message -> ignored
    await adapter.handleOneBotFrame(
      JSON.stringify({
        post_type: 'message',
        message_type: 'group',
        group_id: 777,
        user_id: 10086,
        message: '群里好热闹',
      }),
    )

    // Non-owner private message -> ignored
    await adapter.handleOneBotFrame(
      JSON.stringify({
        post_type: 'message',
        message_type: 'private',
        user_id: 99999,
        message: '陌生人消息',
      }),
    )

    // Owner private message -> accepted
    await adapter.handleOneBotFrame(
      JSON.stringify({
        post_type: 'message',
        message_type: 'private',
        user_id: 10086,
        message_id: 42,
        sender: { nickname: '主人' },
        message: '晚上一起刷B站吗',
      }),
    )

    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({
      platform: 'qq',
      umo: 'qq:private:10086',
      senderId: '10086',
      text: '晚上一起刷B站吗',
    })
  })

  it('sends OneBot HTTP private messages and supports Official v2 fallback', async () => {
    const cfg = createTestConfig(os.tmpdir())
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 88 } }), {
        status: 200,
      }),
    )
    const adapter = new QQAdapter(cfg, { fetchFn: fetchMock as unknown as typeof fetch })
    const res = await adapter.sendMessage('qq:private:10086', { text: '我刚在楼下买咖啡' })
    expect(res.ok).toBe(true)
    expect(res.messageId).toBe('88')
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3000/send_private_msg',
      expect.objectContaining({ method: 'POST' }),
    )

    // Official v2 mode
    const officialCfg = createTestConfig(os.tmpdir())
    officialCfg.platforms.qq.mode = 'official_v2'
    officialCfg.platforms.qq.officialAppId = 'app-1'
    officialCfg.platforms.qq.officialClientSecret = 'sec-1'
    const officialFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'tok-abc', expires_in: 7200 }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'qq-msg-9' }), { status: 200 }))
    const officialAdapter = new QQAdapter(officialCfg, {
      fetchFn: officialFetch as unknown as typeof fetch,
    })
    const offRes = await officialAdapter.sendMessage('qq:private:OPENID_1', { text: '晚安' })
    expect(offRes.ok).toBe(true)
    expect(offRes.messageId).toBe('qq-msg-9')
  })

  it('parses face, mface, reply, record, forward, and file segments cleanly', () => {
    expect(
      parseOneBotMessage([
        { type: 'reply', data: { id: '777' } },
        { type: 'face', data: { id: '179' } },
        { type: 'mface', data: { summary: '小猫探头', url: 'https://img.example/sticker.gif' } },
        { type: 'record', data: { file: 'abc.amr' } },
        { type: 'forward', data: { id: 'fwd-1' } },
        { type: 'file', data: { name: '参考图.zip' } },
        { type: 'text', data: { text: '发给你啦' } },
      ]),
    ).toEqual({
      text: '[表情:doge] [表情包: 小猫探头] [语音消息] [合并转发消息] [文件: 参考图.zip] 发给你啦',
      authoredText: '发给你啦',
      imageUrls: ['https://img.example/sticker.gif'],
      stickerImageUrls: ['https://img.example/sticker.gif'],
      voiceMessage: true,
      voiceFileIds: ['abc.amr'],
      replyToMessageId: '777',
    })

    expect(
      parseOneBotMessage('[CQ:reply,id=888][CQ:face,id=264] 太离谱了 [CQ:record,file=v.amr]'),
    ).toEqual({
      text: '[表情:捂脸] 太离谱了 [语音消息]',
      imageUrls: [],
      voiceMessage: true,
      voiceFileIds: ['v.amr'],
      replyToMessageId: '888',
    })
  })

  it('accepts private pokes, enriches quoted replies, and handles Official v2 C2C events', async () => {
    const cfg = createTestConfig(os.tmpdir())
    const fetchMock = vi.fn(async (url: string | URL) => {
      if (String(url).includes('/get_msg')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            retcode: 0,
            data: { message_type: 'private', sender: { user_id: 10086 }, message: [{ type: 'text', data: { text: '晚饭吃什么好' } }] },
          }),
        )
      }
      return new Response('{}')
    })

    const received: InboundSocialEvent[] = []
    const adapter = new QQAdapter(cfg, {
      listenInbound: false,
      fetchFn: fetchMock as unknown as typeof fetch,
    })
    await adapter.start((event) => {
      received.push(event)
    })

    // Group poke -> strictly ignored
    await adapter.handleOneBotFrame(
      JSON.stringify({
        post_type: 'notice',
        notice_type: 'notify',
        sub_type: 'poke',
        group_id: 9999,
        user_id: 10086,
        target_id: 8888,
        self_id: 8888,
      }),
    )

    // Private poke from owner -> accepted
    await adapter.handleOneBotFrame(
      JSON.stringify({
        post_type: 'notice',
        notice_type: 'notify',
        sub_type: 'poke',
        user_id: 10086,
        target_id: 8888,
        self_id: 8888,
      }),
    )

    // Reply message -> enriches quoted text via /get_msg
    await adapter.handleOneBotFrame(
      JSON.stringify({
        post_type: 'message',
        message_type: 'private',
        user_id: 10086,
        message_id: 500,
        message: [
          { type: 'reply', data: { id: '499' } },
          { type: 'text', data: { text: '我觉得吃火锅' } },
        ],
      }),
    )

    expect(received).toHaveLength(2)
    expect(received[0]).toMatchObject({
      eventKind: 'poke',
      text: '[戳了戳你]',
      senderId: '10086',
    })
    expect(received[1]).toMatchObject({
      eventKind: 'message',
      replyToMessageId: '499',
      text: '我觉得吃火锅',
      quotedText: '晚饭吃什么好',
    })

    // Official v2 C2C event
    const officialCfg = createTestConfig(os.tmpdir())
    officialCfg.owner.channels.qq = 'OPENID_OWNER'
    const officialEvents: InboundSocialEvent[] = []
    const officialAdapter = new QQAdapter(officialCfg, { listenInbound: false })
    await officialAdapter.start((event) => {
      officialEvents.push(event)
    })

    expect(
      await officialAdapter.handleOfficialV2Event({
        t: 'C2C_MESSAGE_CREATE',
        d: {
          id: 'c2c-other',
          content: '陌生人消息',
          author: { user_openid: 'OPENID_STRANGER' },
        },
      }),
    ).toBe(false)

    expect(
      await officialAdapter.handleOfficialV2Event({
        t: 'C2C_MESSAGE_CREATE',
        d: {
          id: 'c2c-1',
          content: '在吗小夏',
          author: { user_openid: 'OPENID_OWNER' },
          attachments: [{ url: 'https://img.example/off.png', content_type: 'image/png' }],
        },
      }),
    ).toBe(true)
    expect(officialEvents).toHaveLength(1)
    expect(officialEvents[0]).toMatchObject({
      senderId: 'OPENID_OWNER',
      text: '在吗小夏',
      imageUrls: ['https://img.example/off.png'],
    })
  })

  it('runs local OneBot v11 Reverse WS loopback with auth, inbound frames, and outbound replies', async () => {
    const cfg = createTestConfig(os.tmpdir())
    cfg.platforms.qq.onebotWsUrl = ''
    cfg.platforms.qq.onebotHttpUrl = ''
    cfg.platforms.qq.onebotAccessToken = 'rev-secret'

    const received: InboundSocialEvent[] = []
    const adapter = new QQAdapter(cfg, { listenInbound: true })
    await adapter.start((ev) => {
      received.push(ev)
    })

    const { port, path: wsPath } = await adapter.startReverseWsServer(0, '127.0.0.1', '/onebot/v11/ws')
    let goodClient: WebSocket | null = null

    try {
      // 1. Unauthorized Reverse WS connection rejected with 1008
      const badCloseCode = await new Promise<number>((resolve) => {
        const bad = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`, {
          headers: { Authorization: 'Bearer wrong-token' },
        })
        bad.on('close', (code) => resolve(code))
        bad.on('error', () => undefined)
      })
      expect(badCloseCode).toBe(1008)

      // 2. Authorized client connects, sends inbound private frame, and receives outbound action
      goodClient = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`, {
        headers: { Authorization: 'Bearer rev-secret' },
      })
      await new Promise<void>((resolve, reject) => {
        goodClient!.once('open', () => resolve())
        goodClient!.once('error', reject)
      })

      const outboundPromise = new Promise<Record<string, unknown>>((resolve) => {
        goodClient!.on('message', (data) => {
          resolve(JSON.parse(data.toString()) as Record<string, unknown>)
        })
      })

      goodClient.send(
        JSON.stringify({
          post_type: 'message',
          message_type: 'private',
          user_id: 10086,
          message_id: 77,
          message: '反向WS连上啦',
        }),
      )

      await vi.waitFor(() => {
        expect(received).toHaveLength(1)
      })
      expect(received[0]?.text).toBe('反向WS连上啦')

      const sendRes = await adapter.sendMessage('qq:private:10086', { text: '反向WS回复成功' })
      expect(sendRes.ok).toBe(true)

      const outboundFrame = await outboundPromise
      expect(outboundFrame).toMatchObject({
        action: 'send_private_msg',
        params: { user_id: 10086, message: '反向WS回复成功' },
      })

      const echoed = new Promise<Record<string, unknown>>((resolve) => {
        goodClient!.once('message', (data) => resolve(JSON.parse(data.toString())))
      })
      const tracked = adapter.sendMessage('qq:private:10086', {
        text: '等确认的分段', requireAcknowledgement: true,
      })
      const trackedFrame = await echoed
      expect(trackedFrame.echo).toEqual(expect.any(String))
      goodClient.send(JSON.stringify({ echo: trackedFrame.echo, status: 'ok', retcode: 0, data: { message_id: 91 } }))
      await expect(tracked).resolves.toMatchObject({ ok: true, messageId: '91' })
    } finally {
      goodClient?.terminate()
      await adapter.stop()
    }
  })

  it('handles Official Bot v2 Webhook Ed25519 handshake, signature verification, and passive msg_id reply', async () => {
    const cfg = createTestConfig(os.tmpdir())
    cfg.owner.channels.qq = 'OPENID_OWNER'
    cfg.platforms.qq.mode = 'official_v2'
    cfg.platforms.qq.officialAppId = 'app-v2'
    cfg.platforms.qq.officialClientSecret = 'my-official-secret'

    let capturedSendBody: Record<string, unknown> | null = null
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.includes('/getAppAccessToken')) {
        return new Response(JSON.stringify({ access_token: 'v2-tok', expires_in: 7200 }))
      }
      if (s.includes('/v2/users/OPENID_OWNER/messages')) {
        capturedSendBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return new Response(JSON.stringify({ id: 'reply-id-1' }))
      }
      return new Response('{}', { status: 404 })
    })

    const received: InboundSocialEvent[] = []
    const bindOfficialOwner = vi.fn(() => true)
    const adapter = new QQAdapter(cfg, {
      fetchFn: fetchMock as unknown as typeof fetch,
      listenInbound: true,
      bindOfficialOwner,
    })
    await adapter.start((ev) => {
      received.push(ev)
    })

    const { url } = await adapter.startOfficialWebhookServer(0, '127.0.0.1', '/qq/webhook')
    try {
      // 1. Callback URL validation handshake (op = 13)
      const valRes = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          op: 13,
          d: { plain_token: 'pt-xyz', event_ts: '1700000123' },
        }),
      })
      expect(valRes.status).toBe(200)
      const valJson = (await valRes.json()) as { plain_token: string; signature: string }
      expect(valJson.plain_token).toBe('pt-xyz')
      expect(valJson.signature).toBe(
        signOfficialValidation('my-official-secret', '1700000123', 'pt-xyz'),
      )

      // 2. Forged signature rejected with 401
      const eventBody = JSON.stringify({
        op: 0,
        t: 'C2C_MESSAGE_CREATE',
        d: {
          id: 'c2c-msg-88',
          content: '今天辛苦啦',
          author: { user_openid: 'OPENID_OWNER' },
        },
      })
      const badSigRes = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature-timestamp': '1700000124',
          'x-signature-ed25519': '00'.repeat(64),
        },
        body: eventBody,
      })
      expect(badSigRes.status).toBe(401)

      // 3. Valid Ed25519 signed C2C event triggers onInbound and caches passive msg_id
      const { privateKey } = deriveOfficialEd25519Keys('my-official-secret')
      const ts = '1700000124'
      const validSig = crypto
        .sign(null, Buffer.from(`${ts}${eventBody}`, 'utf8'), privateKey)
        .toString('hex')
      expect(verifyOfficialWebhookSignature('my-official-secret', ts, eventBody, validSig)).toBe(
        true,
      )

      const goodEventRes = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature-timestamp': ts,
          'x-signature-ed25519': validSig,
        },
        body: eventBody,
      })
      expect(goodEventRes.status).toBe(200)
      expect(received).toHaveLength(1)
      expect(received[0]?.text).toBe('今天辛苦啦')

      const pairing = { op: 0, t: 'C2C_MESSAGE_CREATE', d: {
        id: 'synthetic-pair', content: '绑定 ' + 'a'.repeat(24), author: { user_openid: 'OPENID_OWNER' },
      } }
      expect(await adapter.handleOfficialV2Event(pairing)).toBe(false)
      expect(bindOfficialOwner).not.toHaveBeenCalled()
      const pairingBody = JSON.stringify(pairing)
      const pairingSignature = crypto.sign(null, Buffer.from(ts + pairingBody), privateKey).toString('hex')
      const paired = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-signature-timestamp': ts, 'x-signature-ed25519': pairingSignature }, body: pairingBody,
      })
      expect(paired.status).toBe(200)
      expect(bindOfficialOwner).toHaveBeenCalledWith(pairing.d.content, 'OPENID_OWNER')
      expect(received).toHaveLength(1)

      // 4. Subsequent outbound send attaches cached passive msg_id
      const sendRes = await adapter.sendMessage('qq:private:OPENID_OWNER', {
        text: '你也是呀，早点休息',
      })
      expect(sendRes.ok).toBe(true)
      expect(capturedSendBody).toMatchObject({
        content: '你也是呀，早点休息',
        msg_type: 0,
        msg_id: 'c2c-msg-88',
      })
    } finally {
      await adapter.stop()
    }
  })
})
