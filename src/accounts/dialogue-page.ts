import { accountTerminalCommands } from './terminal-commands.js'

export function renderDialoguePage(nonce: string): string {
  const { accounts } = accountTerminalCommands()
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>对话 · DeepSeek Space</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#f4f5f8;color:#192238;font:16px/1.55 system-ui,sans-serif}main{max-width:980px;margin:auto;padding:28px 16px}h1{margin:12px 0 3px}a{color:#2452a2}
.controls{display:flex;align-items:end;gap:8px;flex-wrap:wrap;margin:16px 0}label{display:flex;flex-direction:column;gap:4px}select,textarea,button{font:inherit;border:1px solid #acb8cc;border-radius:6px;padding:7px;color:#192238;background:white}button{cursor:pointer}button:disabled{opacity:.55;cursor:wait}#messages,#continuation{display:grid;gap:10px}.message{padding:12px 14px;background:white;border:1px solid #dce2ed;border-radius:10px}.message.user{border-color:#b9c9e2;background:#ebf1fb}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;margin:3px 0 0}.meta{color:#46546c;font-size:.9rem}code{overflow-wrap:anywhere}textarea{display:block;width:100%;min-height:90px;margin:16px 0 8px}form{margin-top:8px}#feedback:empty{display:none}[hidden]{display:none!important}
</style>
<main>
<a href="/">设置与账号</a>
<h1>Harness 对话</h1>
<div class="meta" id="mode">正在加载…</div>
<p class="meta" id="terminal-hint">Ubuntu 终端开启 <code>${accounts} dialogues on</code>，关闭 <code>${accounts} dialogues off</code>。</p>
<div class="controls"><label>项目会话<select id="sessions"></select></label><button id="refresh" type="button">刷新</button><button id="older" type="button" hidden>加载更早消息</button></div>
<div id="feedback" class="meta" role="status"></div>
<div id="messages"></div>
<section id="remote" hidden><h2>面板文字续聊</h2>
<p class="meta">使用所选会话的近期文字作为上下文。续聊记录保存在面板，原会话只读。</p>
<div id="continuation"></div>
<form id="composer" method="post" hidden><label>输入文字消息<textarea id="text" maxlength="4000" required></textarea></label><button type="submit">发送</button></form>
</section>
</main>
<script nonce="${nonce}">
const byId = (id) => document.getElementById(id);
const sessions = byId('sessions'), list = byId('messages'), feedback = byId('feedback'), composer = byId('composer'), input = byId('text');
let oldest = null, loaded = null, updating = false, sending = false, more = false, rows = [], rounds = [];
async function api(url, body) {
  const response = await fetch(url, body === undefined ? {} : {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '读取失败');
  return data;
}
function messageNodes(messages) {
  return messages.map((message) => {
    const box = document.createElement('article');
    box.className = 'message ' + (message.role === 'user' ? 'user' : 'assistant');
    const label = document.createElement('div'); label.className = 'meta'; label.textContent = message.role === 'user' ? '你' : 'Harness';
    const text = document.createElement('pre'); text.textContent = message.text;
    box.append(label, text);
    return box;
  });
}
function renderMessages() {
  const nodes = messageNodes(rows);
  if (!nodes.length) { const empty = document.createElement('p'); empty.textContent = '暂无文本消息。'; nodes.push(empty); }
  list.replaceChildren(...nodes);
  byId('older').hidden = !more;
}
async function refresh(earlier = false) {
  if (updating || (earlier && oldest === null)) return;
  updating = true;
  try {
    const data = await api('/api/dialogues');
    byId('mode').textContent = data.sendEnabled ? '终端已开启远程发送' : '只读 · 发送须在 Ubuntu 终端开启';
    const selected = sessions.value;
    if (sessions.dataset.ids !== data.sessions.map((session)=>session.id).join(',')) {
      sessions.dataset.ids = data.sessions.map((session)=>session.id).join(',');
      sessions.replaceChildren(...data.sessions.map((session) => new Option(
        new Date(session.createdAt).toLocaleString('zh-CN') + ' · ' + session.id.slice(-12), session.id,
      )));
      if (data.sessions.some((session)=>session.id === selected)) sessions.value = selected;
    }
    const id = sessions.value;
    composer.hidden = !data.sendEnabled || !id;
    if (!id) { byId('remote').hidden = true; list.textContent = '此项目暂无已保存的 Harness 会话。'; return; }
    if (loaded !== id) { oldest = null; rows = []; rounds = []; more = false; loaded = id; }
    const page = await api('/api/dialogues/' + encodeURIComponent(id) + (earlier && oldest !== null ? '?before=' + oldest : ''));
    if (sessions.value !== id) return;
    const all = new Map([...rows.map((item)=>[item.seq,item]), ...page.messages.map((item)=>[item.seq,item])]);
    rows = [...all.values()].sort((a,b)=>a.seq-b.seq);
    if (earlier || oldest === null) more = page.hasMore;
    oldest = rows[0]?.seq ?? null;
    if (page.continuation) rounds = page.continuation;
    byId('remote').hidden = !data.sendEnabled && !rounds.length;
    byId('continuation').replaceChildren(...messageNodes(rounds.flatMap((round) => [
      {role:'user', text:round.user}, {role:'assistant', text:round.assistant},
    ])));
    renderMessages();
  } catch (error) { feedback.textContent = error.message; }
  finally { updating = false; }
}
sessions.addEventListener('change', () => { feedback.textContent = ''; void refresh(); });
byId('refresh').addEventListener('click', () => { feedback.textContent = ''; void refresh(); });
byId('older').addEventListener('click', () => void refresh(true));
composer.addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (sending || !text || composer.hidden) return;
  sending = true;
  const button = composer.querySelector('button'); button.disabled = true;
  feedback.textContent = '正在等待 Harness 回复…';
  try {
    await api('/api/dialogues/' + encodeURIComponent(sessions.value), {text});
    input.value = '';
    feedback.textContent = '已发送。';
  } catch (error) { feedback.textContent = error.message; }
  finally { sending = false; button.disabled = false; await refresh(); }
});
void refresh(); setInterval(() => void refresh(), 5000);
</script>
</html>`
}
