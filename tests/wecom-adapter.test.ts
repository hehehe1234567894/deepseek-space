import crypto from 'node:crypto'
import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  computeWeComSignature,
  decryptWeComMessage,
  encryptWeComMessage,
  parseWeComXml,
  WeComAdapter,
} from '../src/platforms/wecom-adapter.js'
import type { InboundSocialEvent } from '../src/types.js'
import { createTestConfig } from './fixtures.js'

describe('WeComAdapter', () => {
  const aesKey = crypto.randomBytes(32).toString('base64').replace(/=+$/, '')
  let adapter: WeComAdapter | null = null

  afterEach(async () => {
    if (adapter) {
      await adapter.stop()
      adapter = null
    }
  })

  it('signs, encrypts, decrypts, and parses WeCom XML payloads accurately', () => {
    const sig1 = computeWeComSignature('tok123', '1700000000', 'nonce456', 'encData')
    const sig2 = computeWeComSignature('tok123', '1700000000', 'nonce456', 'encData')
    expect(sig1).toBe(sig2)
    expect(sig1).toHaveLength(40)

    const cipherText = encryptWeComMessage(aesKey, '你好企业微信，晚上去吃火锅吗？', 'corp_abc')
    expect(decryptWeComMessage(aesKey, cipherText, 'corp_abc')).toBe(
      '你好企业微信，晚上去吃火锅吗？',
    )
    expect(() => decryptWeComMessage(aesKey, cipherText, 'wrong_corp')).toThrow(/corpId mismatch/)

    const xml = parseWeComXml(
      '<xml><ToUserName><![CDATA[corp_abc]]></ToUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[测试内容]]></Content><CreateTime>1700000000</CreateTime></xml>',
    )
    expect(xml).toEqual({
      ToUserName: 'corp_abc',
      MsgType: 'text',
      Content: '测试内容',
      CreateTime: '1700000000',
    })
  })

  it('handles encrypted GET verification, POST callbacks, and cached token outbound sends', async () => {
    const cfg = createTestConfig(os.tmpdir())
    cfg.owner.channels.wecomUserId = 'owner_wx'
    cfg.platforms.wecom = {
      enabled: true,
      corpId: 'corp_001',
      agentId: '1000002',
      corpSecret: 'sec_001',
      token: 'cb_token',
      encodingAesKey: aesKey,
      webhookHost: '127.0.0.1',
      webhookPort: 0,
      webhookPath: '/wecom/callback',
      apiBase: 'https://qyapi.mock.local',
    }

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.includes('/cgi-bin/gettoken')) {
        return new Response(
          JSON.stringify({ errcode: 0, access_token: 'wx_tok_123', expires_in: 7200 }),
        )
      }
      if (s.includes('/cgi-bin/message/send') && init?.method === 'POST') {
        return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', msgid: 'wc-msg-1' }))
      }
      return new Response(JSON.stringify({ errcode: 404 }), { status: 404 })
    })

    const received: InboundSocialEvent[] = []
    adapter = new WeComAdapter(cfg, {
      fetchFn: fetchMock as unknown as typeof fetch,
      listenInbound: true,
    })
    await adapter.start((ev) => {
      received.push(ev)
    })

    const { url } = await adapter.startWebhookServer(0, '127.0.0.1', '/wecom/callback')

    // 1. GET verification -> wrong signature rejected, valid signature decrypted & echoed
    const encEcho = encryptWeComMessage(aesKey, 'echo_challenge_ok', 'corp_001')
    const ts = '1700000001'
    const nonce = 'n999'
    const badRes = await fetch(
      `${url}?msg_signature=bad&timestamp=${ts}&nonce=${nonce}&echostr=${encodeURIComponent(encEcho)}`,
    )
    expect(badRes.status).toBe(403)

    const validSig = computeWeComSignature('cb_token', ts, nonce, encEcho)
    const okRes = await fetch(
      `${url}?msg_signature=${validSig}&timestamp=${ts}&nonce=${nonce}&echostr=${encodeURIComponent(encEcho)}`,
    )
    expect(okRes.status).toBe(200)
    expect(await okRes.text()).toBe('echo_challenge_ok')

    // 2. POST encrypted owner message + non-owner ignored + image message
    const postEvent = async (xmlBody: string) => {
      const encMsg = encryptWeComMessage(aesKey, xmlBody, 'corp_001')
      const sig = computeWeComSignature('cb_token', ts, nonce, encMsg)
      return fetch(`${url}?msg_signature=${sig}&timestamp=${ts}&nonce=${nonce}`, {
        method: 'POST',
        headers: { 'content-type': 'application/xml' },
        body: `<xml><Encrypt><![CDATA[${encMsg}]]></Encrypt></xml>`,
      })
    }

    const rStranger = await postEvent(
      '<xml><FromUserName><![CDATA[stranger]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[hi]]></Content></xml>',
    )
    expect(rStranger.status).toBe(200)

    const rOwnerText = await postEvent(
      '<xml><FromUserName><![CDATA[owner_wx]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[在微信问你一句早安]]></Content><MsgId>m1</MsgId><CreateTime>1700000002</CreateTime></xml>',
    )
    expect(rOwnerText.status).toBe(200)

    const rOwnerImg = await postEvent(
      '<xml><FromUserName><![CDATA[owner_wx]]></FromUserName><MsgType><![CDATA[image]]></MsgType><PicUrl><![CDATA[https://img.example/wx.jpg]]></PicUrl><MsgId>m2</MsgId></xml>',
    )
    expect(rOwnerImg.status).toBe(200)

    expect(received).toHaveLength(2)
    expect(received[0]).toMatchObject({
      platform: 'wecom',
      umo: 'wecom:private:owner_wx',
      text: '在微信问你一句早安',
    })
    expect(received[1]).toMatchObject({
      platform: 'wecom',
      text: '[图片消息]',
      imageUrls: ['https://img.example/wx.jpg'],
    })

    // 3. Outbound sendMessage reuses cached access_token across consecutive sends
    const s1 = await adapter.sendMessage('wecom:private:owner_wx', {
      text: '早安！今天也要顺利哦',
      link: 'https://example.com',
    })
    const s2 = await adapter.sendMessage('wecom:private:owner_wx', { text: '第二条消息' })
    expect(s1.ok).toBe(true)
    expect(s1.messageId).toBe('wc-msg-1')
    expect(s2.ok).toBe(true)
    const tokenCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/gettoken'))
    expect(tokenCalls).toHaveLength(1)
  })
})
