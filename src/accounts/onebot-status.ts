import WebSocket from 'ws'

const STATUS_TIMEOUT_MS = 1_200
const STATUS_ECHO = 'deepseek-space-account-status'

export function localOneBotAddress(value: string): URL | undefined {
  try {
    const address = new URL(value)
    if (['ws:', 'wss:'].includes(address.protocol) &&
        ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname) &&
        !address.username && !address.password && !address.hash && !address.search) return address
  } catch {
    return undefined
  }
}

export async function readOneBotLogin(address: URL, token: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let socket: WebSocket
    try {
      socket = new WebSocket(address, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        handshakeTimeout: STATUS_TIMEOUT_MS,
        maxPayload: 128 * 1024,
      })
    } catch {
      resolve(false)
      return
    }

    let finished = false
    const finish = (online: boolean) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      socket.terminate()
      resolve(online)
    }
    const timer = setTimeout(() => finish(false), STATUS_TIMEOUT_MS)
    socket.on('error', () => finish(false))
    socket.once('close', () => finish(false))
    socket.once('open', () => {
      socket.send(JSON.stringify({ action: 'get_login_info', params: {}, echo: STATUS_ECHO }), (error) => {
        if (error) finish(false)
      })
    })
    socket.on('message', (body) => {
      try {
        const reply = JSON.parse(body.toString())
        if (reply?.echo !== STATUS_ECHO) return
        const account = reply.data?.user_id
        const accepted = reply.retcode === 0 || (reply.retcode === undefined && reply.status === 'ok')
        finish(accepted && (typeof account === 'number' ? account > 0 : /^[1-9]\d*$/.test(String(account ?? ''))))
      } catch {
        // Other OneBot events can arrive before the response.
      }
    })
  })
}
