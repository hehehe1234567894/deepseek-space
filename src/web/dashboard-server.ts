import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import { createLogger } from '../logger.js'
import type { LivingStore } from '../storage/living-store.js'
import type {
  AppConfig,
  FeaturesConfig,
  LifeEventStatus,
  PersonaConfig,
  RuntimeOverrides,
} from '../types.js'

const logger = createLogger('dashboard')
const MAX_BODY_BYTES = 64 * 1024

export interface DashboardServerDeps {
  config: AppConfig
  persona: PersonaConfig
  store: LivingStore
  host?: string
  port?: number
  authToken?: string
}

export class DashboardServer {
  private readonly config: AppConfig
  private readonly persona: PersonaConfig
  private readonly store: LivingStore
  private readonly host: string
  private readonly port: number
  private readonly authToken: string

  private server: http.Server | null = null
  private boundUrl: string | null = null

  constructor(deps: DashboardServerDeps) {
    this.config = deps.config
    this.persona = deps.persona
    this.store = deps.store
    this.host = deps.host ?? deps.config.dashboard.host
    this.port = deps.port ?? deps.config.dashboard.port
    this.authToken = (deps.authToken ?? deps.config.dashboard.authToken).trim()
  }

  getUrl(): string | null {
    return this.boundUrl
  }

  async start(): Promise<{ host: string; port: number; url: string }> {
    if (this.server && this.boundUrl) {
      const addr = this.server.address()
      const actualPort = typeof addr === 'object' && addr ? addr.port : this.port
      return { host: this.host, port: actualPort, url: this.boundUrl }
    }

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.port, this.host, () => {
        server.off('error', reject)
        resolve()
      })
    })

    const addr = server.address()
    const actualPort = typeof addr === 'object' && addr ? addr.port : this.port
    const urlHost = this.host === '0.0.0.0' ? '127.0.0.1' : this.host
    this.server = server
    this.boundUrl = `http://${urlHost}:${actualPort}`
    logger.info(`Dashboard listening on ${this.boundUrl}`)
    return { host: this.host, port: actualPort, url: this.boundUrl }
  }

  async stop(): Promise<void> {
    const srv = this.server
    if (!srv) return
    this.server = null
    this.boundUrl = null
    await new Promise<void>((resolve) => {
      srv.closeAllConnections?.()
      srv.close(() => resolve())
    })
  }

  private isAuthorized(req: IncomingMessage): boolean {
    if (!this.authToken) return true
    const authHeader = req.headers.authorization ?? ''
    if (authHeader === `Bearer ${this.authToken}`) return true
    const tokenHeader = req.headers['x-dashboard-token']
    if (typeof tokenHeader === 'string' && tokenHeader === this.authToken) return true
    return false
  }

  private getEffectiveConfig() {
    const overrides = this.store.getRuntimeOverrides()
    return {
      observeMode: overrides.observeMode ?? this.config.outbox.observeMode,
      features: {
        ...this.config.features,
        ...(overrides.features ?? {}),
      },
      onlyBoundSessions: overrides.onlyBoundSessions ?? this.config.dsh.onlyBoundSessions,
      boundSessionIds: overrides.boundSessionIds ?? this.config.dsh.boundSessionIds,
      dailyLimits: this.config.outbox.dailyLimits,
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase()
    const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = urlObj.pathname

    try {
      if (pathname.startsWith('/api/') && !this.isAuthorized(req)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized: invalid or missing dashboard token.' })
        return
      }

      if (method === 'GET' && pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(renderDashboardHtml(this.persona.identity.name))
        return
      }

      if (method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, {
          ok: true,
          persona: {
            name: this.persona.identity.name,
            city: this.persona.identity.city,
            occupation: this.persona.identity.occupation,
            role: this.persona.identity.role,
          },
          moodState: this.store.getMoodState(),
          relationshipState: this.store.getRelationshipState(),
          drives: this.store.getDriveState(),
          proactiveState: this.store.getProactiveState(),
          worldContext: this.store.getWorldContext(),
          dshSessionId: this.store.getDshSessionId(),
          roamSessionId: this.store.getRoamSessionId(),
          todayAutonomousWakes: this.store.countTodayAutonomousWakes(
            this.config.proactive.timezoneOffset,
          ),
          maxDailyAutonomousWakes:
            this.config.outbox.dailyLimits.maxDailyAutonomousWakes ?? 24,
          effectiveConfig: this.getEffectiveConfig(),
          timeline: this.store.listLifeEvents(20),
          decisionLogs: this.store.listDecisionLogs(30),
          alerts: this.store.listDecisionLogs(15, 'alert'),
          memories: this.store.listMemories(25),
          promises: this.store.listPromises('pending', 20),
          recentMessages: this.store.listRecentMessages(25),
        })
        return
      }

      if (method === 'GET' && pathname === '/api/replies') {
        const filter = urlObj.searchParams.get('filter') ?? 'recent'
        if (filter !== 'recent' && filter !== 'active' && filter !== 'attention' && filter !== 'reviewed') {
          sendJson(res, 400, { ok: false, error: '未知的回复筛选条件。' })
          return
        }
        res.setHeader('cache-control', 'no-store')
        sendJson(res, 200, { ok: true, replies: this.store.replies.listSummaries(filter) })
        return
      }

      const replyReview = pathname.match(/^\/api\/replies\/([1-9]\d*)\/review$/)
      if (method === 'POST' && replyReview) {
        const id = Number(replyReview[1])
        const contentType = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
        if (!Number.isSafeInteger(id) || contentType !== 'application/json' || (await readJsonBody(req)).reviewed !== true) {
          sendJson(res, 400, { ok: false, error: '请确认要标记的回复。' })
          return
        }
        const result = this.store.replies.review(id, Date.now())
        if (result === 'missing') {
          sendJson(res, 404, { ok: false, error: '找不到这条回复。' })
        } else if (result === 'not_reviewable') {
          sendJson(res, 409, { ok: false, error: '只有失败或待确认的回复可以标为已核对。' })
        } else {
          sendJson(res, 200, { ok: true })
        }
        return
      }

      if (method === 'POST' && pathname === '/api/settings') {
        const body = await readJsonBody(req)
        const patch: RuntimeOverrides = {}
        if (typeof body.observeMode === 'boolean') {
          patch.observeMode = body.observeMode
        }
        if (typeof body.onlyBoundSessions === 'boolean') {
          patch.onlyBoundSessions = body.onlyBoundSessions
        }
        if (Array.isArray(body.boundSessionIds)) {
          patch.boundSessionIds = body.boundSessionIds
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.trim())
            .filter(Boolean)
        }
        if (body.bindCurrentSession === true) {
          const currentSid = this.store.getDshSessionId()
          if (currentSid) {
            const baseList =
              patch.boundSessionIds ??
              this.store.getRuntimeOverrides().boundSessionIds ??
              this.config.dsh.boundSessionIds
            patch.boundSessionIds = Array.from(new Set([...baseList, currentSid]))
          }
        }
        if (body.features && typeof body.features === 'object' && !Array.isArray(body.features)) {
          const rawFeatures = body.features as Record<string, unknown>
          const cleanFeatures: Partial<FeaturesConfig> = {}
          for (const key of [
            'proactiveContact',
            'autonomousRoam',
            'ambientLifeEvents',
            'publicPosting',
            'publicCommenting',
            'memoryConsolidation',
          ] as const) {
            if (typeof rawFeatures[key] === 'boolean') {
              cleanFeatures[key] = rawFeatures[key]
            }
          }
          if (Object.keys(cleanFeatures).length > 0) {
            patch.features = cleanFeatures
          }
        }

        const overrides = this.store.setRuntimeOverrides(patch)
        sendJson(res, 200, {
          ok: true,
          overrides,
          effectiveConfig: this.getEffectiveConfig(),
        })
        return
      }

      const lifeMatch = pathname.match(/^\/api\/life-events\/([^/]+)\/status$/)
      if (method === 'POST' && lifeMatch) {
        const eventId = decodeURIComponent(lifeMatch[1]!)
        const body = await readJsonBody(req)
        const status = body.status
        if (status !== 'planned' && status !== 'done' && status !== 'skipped') {
          sendJson(res, 400, {
            ok: false,
            error: 'status must be one of planned | done | skipped',
          })
          return
        }
        const reason = typeof body.reason === 'string' ? body.reason : undefined
        const lifeEvent = this.store.updateLifeEventStatus(
          eventId,
          status as LifeEventStatus,
          reason !== undefined ? { reason } : undefined,
        )
        if (!lifeEvent) {
          sendJson(res, 404, { ok: false, error: `Life event not found: ${eventId}` })
          return
        }
        sendJson(res, 200, { ok: true, lifeEvent })
        return
      }

      sendJson(res, 404, { ok: false, error: 'Not found' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const statusCode = msg === 'PAYLOAD_TOO_LARGE' ? 413 : msg === 'INVALID_JSON' ? 400 : 500
      sendJson(res, statusCode, { ok: false, error: msg })
    }
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE')
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('INVALID_JSON')
    }
    return parsed as Record<string, unknown>
  } catch {
    throw new Error('INVALID_JSON')
  }
}

function renderDashboardHtml(personaName: string): string {
  const safeName = personaName.replace(/[<>&"']/g, '')
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — DeepSeek Space 伴侣控制台</title>
  <style>
    :root {
      --bg: #0f172a; --panel: #1e293b; --border: #334155; --text: #f1f5f9;
      --muted: #94a3b8; --accent: #38bdf8; --ok: #4ade80; --warn: #fbbf24; --danger: #f87171;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg); color: var(--text); line-height: 1.5; padding: 20px;
    }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 18px; }
    h1 { font-size: 1.35rem; margin: 0; }
    .sub { color: var(--muted); font-size: 0.9rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
      padding: 16px; overflow: hidden;
    }
    .card h2 { font-size: 1rem; margin: 0 0 12px; color: var(--accent); display: flex; justify-content: space-between; }
    .kv { display: flex; justify-content: space-between; gap: 8px; padding: 4px 0; border-bottom: 1px dashed rgba(148,163,184,0.16); font-size: 0.9rem; }
    .kv:last-child { border-bottom: none; }
    .meter { margin: 8px 0; font-size: 0.86rem; }
    .meter-bar { height: 7px; background: #0b1220; border-radius: 999px; overflow: hidden; margin-top: 4px; }
    .meter-fill { height: 100%; background: linear-gradient(90deg, #38bdf8, #818cf8); transition: width 0.25s; }
    .toggle-row { display: flex; justify-content: space-between; align-items: center; padding: 6px 0; font-size: 0.9rem; }
    button {
      background: #0284c7; color: #fff; border: none; border-radius: 6px; padding: 6px 12px;
      cursor: pointer; font-size: 0.82rem;
    }
    button.secondary { background: #334155; }
    button.warn { background: #b45309; }
    button:hover { opacity: 0.9; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.75rem; background: #334155; }
    .pill.planned { background: rgba(56,189,248,0.2); color: #7dd3fc; }
    .pill.done { background: rgba(74,222,128,0.2); color: #86efac; }
    .pill.skipped { background: rgba(251,191,36,0.2); color: #fde68a; }
    .pill.alert { background: rgba(248,113,113,0.2); color: #fca5a5; }
    .list { max-height: 310px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
    .item { background: rgba(15,23,42,0.55); border: 1px solid rgba(148,163,184,0.15); border-radius: 8px; padding: 8px 10px; font-size: 0.86rem; }
    .item-actions { margin-top: 6px; display: flex; gap: 6px; flex-wrap: wrap; }
    .reply-title { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 4px; }
    .reply-filter { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
    .reply-filter select { background: #0f172a; color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 5px 8px; }
    #replyFeedback { margin-top: 8px; }
    #replyFeedback:empty { display: none; }
    input[type="text"] {
      width: 100%; background: #0f172a; color: var(--text); border: 1px solid var(--border);
      border-radius: 6px; padding: 6px 8px; font-size: 0.85rem; margin-top: 4px;
    }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>${safeName} · 活人伴侣控制台</h1>
      <div class="sub" id="subtitle">加载中...</div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;">
      <button class="secondary" onclick="setTokenPrompt()">设置访问令牌</button>
      <button onclick="refreshState()">立即刷新</button>
    </div>
  </header>

  <div class="grid">
    <section class="card">
      <h2>状态与现实锚点</h2>
      <div id="statusPanel"></div>
      <h2 style="margin-top:14px;">五维内驱力 (Zero-Token)</h2>
      <div id="drivesPanel"></div>
    </section>

    <section class="card">
      <h2>功能开关 & 会话绑定 (实时生效)</h2>
      <div id="controlsPanel"></div>
    </section>

    <section class="card">
      <h2>今日生活时间线 (想做 / 已做 / 决定不做)</h2>
      <div class="list" id="timelinePanel"></div>
    </section>

    <section class="card">
      <h2>System 1 唤醒决策 & 告警</h2>
      <div class="list" id="logsPanel"></div>
    </section>

    <section class="card">
      <h2>长期记忆 & 待兑现约定</h2>
      <div class="list" id="memoryPanel"></div>
    </section>

    <section class="card">
      <h2>最近跨平台私聊记录</h2>
      <div class="list" id="messagesPanel"></div>
    </section>

    <section class="card">
      <h2>回复进度</h2>
      <label class="reply-filter"><span class="sub">显示</span>
        <select id="replyFilter">
          <option value="recent">最近回复</option>
          <option value="active">处理中</option>
          <option value="attention">待核对</option>
          <option value="reviewed">已核对</option>
        </select>
      </label>
      <div class="list" id="repliesPanel"><div class="sub">正在读取回复记录…</div></div>
      <div class="sub" id="replyFeedback" role="status"></div>
    </section>
  </div>

  <script>
    const TOKEN_KEY = 'dsh_space_dashboard_token';
    const companionName = ${JSON.stringify(safeName)};
    function getHeaders() {
      const token = localStorage.getItem(TOKEN_KEY) || '';
      const h = { 'content-type': 'application/json' };
      if (token) h['authorization'] = 'Bearer ' + token;
      return h;
    }
    function setTokenPrompt() {
      const val = prompt('输入 DASHBOARD_AUTH_TOKEN（留空清除）:', localStorage.getItem(TOKEN_KEY) || '');
      if (val === null) return;
      if (val.trim()) localStorage.setItem(TOKEN_KEY, val.trim());
      else localStorage.removeItem(TOKEN_KEY);
      refreshState();
    }
    async function api(path, options = {}) {
      const res = await fetch(path, { ...options, headers: { ...getHeaders(), ...(options.headers || {}) } });
      if (res.status === 401) {
        document.getElementById('subtitle').textContent = '需要访问令牌（点击右上角“设置访问令牌”）';
        throw new Error('Unauthorized');
      }
      return res.json();
    }
    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    async function savePatch(patch) {
      await api('/api/settings', { method: 'POST', body: JSON.stringify(patch) });
      await refreshState();
    }
    async function updateLifeStatus(id, status) {
      const reason = status === 'skipped' ? prompt('可选：不想做的原因', '') : undefined;
      if (status === 'skipped' && reason === null) return;
      await api('/api/life-events/' + encodeURIComponent(id) + '/status', {
        method: 'POST',
        body: JSON.stringify({ status, ...(reason ? { reason } : {}) }),
      });
      await refreshState();
    }
    const replyFilter = document.getElementById('replyFilter');
    const repliesPanel = document.getElementById('repliesPanel');
    const replyFeedback = document.getElementById('replyFeedback');
    const replyStates = { pending: '等待生成', generating: '正在生成', ready: '等待发送', sending: '正在等待平台确认', done: '已处理', failed: '失败', unknown: '送达待确认' };
    const replyReasons = { generation_error: '生成回复时发生错误', platform_send: '平台发送异常', platform_unavailable: '发送渠道不可用', interrupted: '处理过程中断', unauthorized: '当前主人绑定已变化', observed: '试运行记录' };
    const replyTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    let replyRequest = 0;
    async function refreshReplies() {
      const request = ++replyRequest;
      try {
        const data = await api('/api/replies?filter=' + encodeURIComponent(replyFilter.value));
        if (request !== replyRequest) return;
        if (!data.ok) throw new Error(data.error);
        repliesPanel.innerHTML = data.replies.map((reply) => {
          const hasIssue = reply.state === 'failed' || reply.state === 'unknown';
          const label = reply.retryAt ? '等待重试' : reply.outcome === 'observed' ? '试运行记录' : replyStates[reply.state];
          const reason = reply.outcome && reply.outcome !== 'observed' ? replyReasons[reply.outcome] : '';
          return '<div class="item"><div class="reply-title"><strong>' + esc(reply.platform.toUpperCase()) + ' #' + esc(reply.id) + '</strong> ' +
            '<span class="pill ' + (hasIssue ? 'alert' : reply.state === 'done' ? 'done' : 'planned') + '">' + esc(label) + '</span>' +
            (reply.reviewedAt ? '<span class="pill">已核对</span>' : '') + '</div>' +
            '<div class="sub">' + esc(replyTime.format(reply.arrivedAt)) + ' 收到 · 已确认 ' + esc(reply.confirmedParts) + ' 段' +
            (reply.retryAt ? ' · ' + esc(replyTime.format(reply.retryAt)) + ' 后重试' : '') + '</div>' +
            (reason ? '<div class="sub">' + esc(reason) + '</div>' : '') +
            (hasIssue && !reply.reviewedAt ? '<div class="item-actions"><button class="secondary" type="button" data-review-id="' + esc(reply.id) + '">标为已核对</button></div>' : '') + '</div>';
        }).join('') || '<div class="sub">当前筛选下没有回复记录</div>';
      } catch (error) {
        if (request === replyRequest) repliesPanel.textContent = '暂时无法读取回复记录';
      }
    }
    replyFilter.addEventListener('change', () => { replyFeedback.textContent = ''; void refreshReplies(); });
    repliesPanel.addEventListener('click', async (event) => {
      const button = event.target.closest('button[data-review-id]');
      if (!button || button.disabled) return;
      button.disabled = true;
      replyFeedback.textContent = '';
      try {
        const result = await api('/api/replies/' + encodeURIComponent(button.dataset.reviewId) + '/review', {
          method: 'POST', body: JSON.stringify({ reviewed: true }),
        });
        if (!result.ok) throw new Error(result.error);
        replyFeedback.textContent = '已标为核对完成。';
        await refreshReplies();
      } catch (error) {
        replyFeedback.textContent = '标记未保存，请刷新后重试。';
        button.disabled = false;
      }
    });
    async function refreshState() {
      void refreshReplies();
      try {
        const data = await api('/api/state');
        if (!data.ok) return;
        const wc = data.worldContext ? data.worldContext.summaryText : '未获取实时天气锚点';
        document.getElementById('subtitle').textContent =
          data.persona.city + ' · ' + data.persona.occupation + ' | ' + wc;

        document.getElementById('statusPanel').innerHTML = [
          ['当前情绪', data.moodState.mood + ' (精力 ' + data.moodState.energy + '/100)'],
          ['正在做', data.moodState.activity],
          ['关系阶段', data.relationshipState.stage + ' (亲密度 ' + data.relationshipState.intimacy + '/100)'],
          ['今日自主唤醒', data.todayAutonomousWakes + ' / ' + data.maxDailyAutonomousWakes],
          ['主 DSH 会话', data.dshSessionId || '未创建'],
          ['漫游 Worker', data.roamSessionId || '未创建'],
        ].map(([k, v]) => '<div class="kv"><span>' + esc(k) + '</span><span>' + esc(v) + '</span></div>').join('');

        const d = data.drives || {};
        document.getElementById('drivesPanel').innerHTML = [
          ['无聊度 boredom', d.boredom ?? 0],
          ['孤独度 loneliness', d.loneliness ?? 0],
          ['小情绪 irritation', d.irritation ?? 0],
          ['分享欲 shareUrge', d.shareUrge ?? 0],
          ['精力 energy', d.energy ?? 0],
        ].map(([label, val]) =>
          '<div class="meter"><div class="kv"><span>' + esc(label) + '</span><span>' + val + '/100</span></div>' +
          '<div class="meter-bar"><div class="meter-fill" style="width:' + Math.max(0, Math.min(100, val)) + '%"></div></div></div>'
        ).join('') + '<div class="sub">连续空醒退避计数: ' + (d.consecutiveIdleWakes ?? 0) + '</div>';

        const eff = data.effectiveConfig;
        const featureItems = [
          ['proactiveContact', '主动私聊触达'],
          ['autonomousRoam', '自主浏览漫游'],
          ['ambientLifeEvents', '自发日常小插曲'],
          ['publicPosting', '公开动态发布'],
          ['publicCommenting', '公开视频评论 (高风险默认关)'],
          ['memoryConsolidation', '深夜记忆整理与衰减'],
        ];
        let controlsHtml = '<div class="toggle-row"><span>试运行模式 (observeMode)</span><input type="checkbox" ' +
          (eff.observeMode ? 'checked' : '') + ' onchange="savePatch({observeMode:this.checked})" /></div>';
        for (const [key, label] of featureItems) {
          controlsHtml += '<div class="toggle-row"><span>' + esc(label) + '</span><input type="checkbox" ' +
            (eff.features[key] ? 'checked' : '') + ' onchange="savePatch({features:{\\'' + key + '\\':this.checked}})" /></div>';
        }
        controlsHtml += '<div class="toggle-row"><span>仅在绑定会话激活 (onlyBoundSessions)</span><input type="checkbox" ' +
          (eff.onlyBoundSessions ? 'checked' : '') + ' onchange="savePatch({onlyBoundSessions:this.checked})" /></div>';
        controlsHtml += '<div style="margin-top:8px;"><label class="sub">已绑定会话 ID（逗号分隔）</label>' +
          '<input id="boundInput" type="text" value="' + esc((eff.boundSessionIds || []).join(', ')) + '" />' +
          '<div class="item-actions">' +
          '<button onclick="saveBoundIds()">保存绑定会话</button>' +
          '<button class="secondary" onclick="savePatch({bindCurrentSession:true})">绑定当前主会话</button>' +
          '</div></div>';
        document.getElementById('controlsPanel').innerHTML = controlsHtml;

        const statusNames = { planned: '想做', done: '已做', skipped: '决定不做' };
        document.getElementById('timelinePanel').innerHTML = (data.timeline || []).map((e) =>
          '<div class="item"><span class="pill ' + esc(e.status) + '">' + esc(statusNames[e.status] || e.status) + '</span> ' +
          '<strong>' + esc(e.title) + '</strong><div class="sub">' + esc(e.summary) + (e.reason ? '（原因: ' + esc(e.reason) + '）' : '') + '</div>' +
          '<div class="item-actions">' +
          '<button class="secondary" onclick="updateLifeStatus(\\'' + esc(e.id) + '\\',\\'done\\')">标为已做</button>' +
          '<button class="warn" onclick="updateLifeStatus(\\'' + esc(e.id) + '\\',\\'skipped\\')">决定不做</button>' +
          '</div></div>'
        ).join('') || '<div class="sub">暂无时间线记录</div>';

        document.getElementById('logsPanel').innerHTML = (data.decisionLogs || []).map((l) =>
          '<div class="item"><span class="pill ' + (l.kind === 'alert' ? 'alert' : '') + '">' + esc(l.kind) + ' / ' + esc(l.source) + '</span> ' +
          '<strong>' + esc(l.impulse) + '</strong> (' + (l.shouldWake ? '唤醒' : '跳过') + ')<div class="sub">' + esc(l.summary) + '</div></div>'
        ).join('') || '<div class="sub">暂无唤醒日志</div>';

        const memHtml = (data.promises || []).map((p) =>
          '<div class="item"><span class="pill planned">待办约定</span> ' + esc(p.content) + ' <span class="sub">(' + esc(p.dueAt) + ')</span></div>'
        ).join('') + (data.memories || []).map((m) =>
          '<div class="item"><span class="pill">重要度 ' + m.importance + '</span> [' + esc(m.category) + '] ' + esc(m.content) + '</div>'
        ).join('');
        document.getElementById('memoryPanel').innerHTML = memHtml || '<div class="sub">暂无记忆与约定</div>';

        document.getElementById('messagesPanel').innerHTML = (data.recentMessages || []).map((m) =>
          '<div class="item"><span class="pill">' + esc(m.platform) + ' · ' + (m.direction === 'inbound' ? '主人' : esc(companionName)) + '</span> ' +
          esc(m.content) + '</div>'
        ).join('') || '<div class="sub">暂无消息记录</div>';
      } catch (e) {
        console.error(e);
      }
    }
    function saveBoundIds() {
      const raw = document.getElementById('boundInput').value || '';
      const ids = raw.split(',').map((s) => s.trim()).filter(Boolean);
      savePatch({ boundSessionIds: ids });
    }
    refreshState();
    setInterval(refreshState, 8000);
  </script>
</body>
</html>`
}
