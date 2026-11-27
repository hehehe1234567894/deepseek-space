import { ACCOUNT_FIELDS } from './account-settings.js'
import { accountTerminalCommands } from './terminal-commands.js'

const names = { bilibili: 'B 站', douyin: '抖音' }

export function renderAccountPage(nonce: string, dialogues = false, port = 3790): string {
  const commands = accountTerminalCommands()
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>设置与账号 · DeepSeek Space</title>
<style nonce="${nonce}">
  *{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:#f4f5f8;color:#192238;font:16px/1.55 system-ui,sans-serif}
  main{max-width:970px;margin:auto;padding:32px 16px}h1{font-size:1.8rem;margin:0 0 4px}h2{font-size:1.2rem;margin:0 0 8px}#account-heading{margin:24px 0 -8px}
  p{margin:6px 0 12px;color:#46546c}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:16px;margin-top:20px}
  section{background:white;border:1px solid #dce2ed;border-radius:12px;padding:18px}label{display:block;font-size:.9rem;margin:10px 0}
  input:not([type=checkbox]),select{display:block;width:100%;font:inherit;color:inherit;background:white;padding:8px;margin-top:4px;border:1px solid #a9b6ca;border-radius:6px}
  input:disabled,select:disabled{color:#566178;background:#eef0f4;cursor:not-allowed}fieldset{margin:0;padding:0;border:0;min-width:0}fieldset:disabled, .terminal-only{color:#566178}code{overflow-wrap:anywhere;color:#25416c;background:#eef0f4;border-radius:4px;padding:2px 4px}
  button{font:inherit;font-size:.9rem;color:white;background:#2452a2;border:1px solid #2452a2;border-radius:6px;padding:6px 10px;cursor:pointer}
  button.secondary{background:white;color:#2452a2}button:disabled{opacity:.55;cursor:wait}.actions{display:flex;flex-wrap:wrap;gap:8px}
  .qr{display:block;padding:12px;margin-top:8px;background:white;border:1px solid #dce2ed;border-radius:8px;width:fit-content}.qr[hidden]{display:none}.qr img{display:block;min-width:145px;height:auto;max-width:245px}.status{display:block;color:#344764;font-size:.88rem;margin:8px 0}output{display:block;color:#25416c;min-height:1.5em;margin-top:8px}
</style>
<main>
<h1>设置与账号</h1>
${dialogues ? '<a href="/dialogues">查看 Harness 对话</a>' : ''}
<div class="grid">
<section>
<h2>回复设置</h2>
<form id="preferences" method="post">
<fieldset disabled>
<label>回复节奏<select name="mode"><option value="natural">自然</option><option value="instant">即时</option><option value="slow">放慢</option></select></label>
<label><input name="allowMultiMessage" type="checkbox"> 长回复分段发送</label>
<label><input name="typingEnabled" type="checkbox"> 显示正在输入</label>
<label>连续来信合并等待（毫秒）<input name="inboundDebounceMs" type="number" min="0" max="2000" step="1" required></label>
<button>保存回复设置</button>
</fieldset>
<output aria-live="polite">正在读取设置…</output>
</form>
<p>保存后，运行中的伴侣在下次启动时读取设置。</p>
</section>
<section class="terminal-only">
<h2>终端设置</h2>
${dialogues ? `<label>远程对话发送<input id="send-status" disabled value="正在读取"></label>
<p>终端开启 <code>${commands.accounts} dialogues on</code><br>终端关闭 <code>${commands.accounts} dialogues off</code>。刷新对话页即可看到开关状态。</p>` : ''}
<label>当前面板端口<input type="number" disabled value="${port}"></label>
<p>用新端口重启本机面板，例如 <code>${commands.port}</code>。EasyTier 面板沿用原启动命令中的地址和证书参数，将 <code>--port</code> 改为新端口。</p>
<label>运行配置<input disabled value="在 Ubuntu 终端编辑"></label>
<p>修改监听地址、模型、服务地址和主动发消息等配置，运行 <code>${commands.config}</code>。使用过自定义目录或 <code>--config</code> 的，请编辑对应文件。</p>
</section>
</div>
<h2 id="account-heading">账号绑定</h2>
<div class="grid" aria-labelledby="account-heading">
<section>
<h2>QQ</h2>
<span class="status" id="status-qq">正在读取状态…</span>
<p>NapCat、Lagrange 和 LLOneBot 使用 OneBot。留空会保留原设置，保存后在伴侣下次启动时读取。</p>
<form id="qq-settings" method="post" autocomplete="off">
<label>终端授权码<input name="setupCode" type="password" maxlength="32" autocomplete="off" required></label>
<p>在运行 DeepSeek Space 的终端执行 <code>${commands.accounts} qq-panel-code</code>。授权码十分钟有效，每次保存或生成绑定码使用一次。</p>
<fieldset id="qq-fields" disabled>
${ACCOUNT_FIELDS.qq.map(({ key, label, secret, options }) => `<label>${label}${options
  ? `<select name="${key}"><option value="">保留原设置</option>${options.map(({ value, label }) => `<option value="${value}">${label}</option>`).join('')}</select>`
  : `<input name="${key}" type="${secret || key === 'ownerId' || key === 'officialAppId' ? 'password' : 'text'}" autocomplete="off" maxlength="512">`}</label>`).join('')}
<div class="actions">
<button type="submit" value="save">保存 QQ 设置</button>
<button type="submit" value="pair" class="secondary">生成官方机器人绑定码</button>
</div>
</fieldset>
<output aria-live="polite"></output>
</form>
<p>使用官方机器人时，保存设置并启用已验签的私聊回调，再生成绑定码。终端仍可用 <code>${commands.accounts} qq</code> 配置，或用 <code>${commands.accounts} pair-qq</code> 生成绑定码。</p>
</section>
${(['bilibili', 'douyin'] as const).map((platform) => `
<section>
<h2>${names[platform]}</h2>
<span class="status" id="status-${platform}">正在读取状态…</span>
<form data-platform="${platform}" method="post" autocomplete="off">
<fieldset disabled aria-label="仅终端可以修改">
${ACCOUNT_FIELDS[platform].map(({ label }) => `<label>${label}<input placeholder="在终端修改"></label>`).join('')}
</fieldset>
<p>修改账号设置 <code>${commands.accounts} ${platform}</code>。伴侣下次启动时读取。</p>
<div class="actions">
<button class="secondary" type="button" data-action="remote-login">远程扫码</button><button class="secondary" type="button" data-action="login">打开 Ubuntu 浏览器</button><button class="secondary" type="button" data-action="verify">检查登录态</button>
</div>
<div class="qr" id="qr-${platform}" hidden>
  <img alt="${names[platform]} 官方扫码登录二维码">
  <button class="secondary" type="button" data-action="remote-cancel">取消扫码</button>
</div>
<output data-feedback></output>
</form>
</section>`).join('')}
<section>
<h2>个人微信 · ClawBot</h2>
<p>用微信扫描官方授权码。此入口保存机器人授权，自动收发尚未接到伴侣。</p>
<span class="status" id="status-wechat">正在读取状态…</span>
<form data-platform="wechat" method="post" autocomplete="off">
<div class="actions"><button class="secondary" type="button" data-action="remote-login">远程扫码</button></div>
<div class="qr" id="qr-wechat" hidden><img alt="微信 ClawBot 官方授权二维码"></div>
<label id="wechat-code" hidden>手机显示的确认数字<input type="password" name="code" inputmode="numeric" autocomplete="off" maxlength="8"></label>
<div class="actions"><button class="secondary" type="button" data-action="pin" hidden>提交确认数字</button><button class="secondary" type="button" data-action="remote-cancel" hidden>取消扫码</button></div>
<output data-feedback aria-live="polite"></output>
</form>
</section>
</div>
</main>
<script nonce="${nonce}">
const labels = {scan:'请用对应平台 App 扫描二维码',scanned:'已扫码，请在手机上确认',pin:'请输入微信手机端显示的确认数字',challenge:'平台要求人工安全验证，请使用 Ubuntu 浏览器',expired:'二维码已过期，可以重新扫码',unverified:'登录态待检查',opening:'正在准备登录',closed:'登录窗口已关闭，可以检查登录态',saved:'找到已保存的登录信息',missing:'未找到登录信息',unavailable:'登录服务暂不可用'};
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作失败');
  return data;
}
async function refresh() {
  try {
    const state = await api('/api/accounts');
    for (const platform of ['qq','bilibili','douyin','wechat']) {
      const info = state[platform];
      const detail = platform === 'qq'
        ? (info.mode === 'official_v2'
          ? (info.officialReady ? '官方机器人设置已填写，可以生成绑定码' : '官方机器人设置不完整')
          : (info.oneBotConfigured ? '已配置 OneBot 连接方式' + (info.oneBotReversePort ? ' · 反向端口 ' + info.oneBotReversePort : '') : '请核对 QQ 消息通道配置'))
        : labels[info.login];
      const qr = document.getElementById('qr-'+platform);
      if (qr) {
        qr.hidden = info.login !== 'scan' || !info.qrVersion;
        if (!qr.hidden) {
          const image = qr.querySelector('img');
          const src = '/api/accounts/'+platform+'/qr?v='+info.qrVersion;
          if (image.getAttribute('src') !== src) image.setAttribute('src', src);
        } else qr.querySelector('img').removeAttribute('src');
      }
      document.getElementById('status-'+platform).textContent = platform === 'wechat'
        ? (info.authorized ? '授权已保存' : info.login === 'unverified' ? '等待授权' : detail)
        : (info.ownerConfigured ? '已设置联系人' : '未设置联系人') + ' · ' + detail;
      if (platform === 'wechat') {
        document.getElementById('wechat-code').hidden = info.login !== 'pin';
        const form = document.querySelector('[data-platform=wechat]');
        form.querySelector('[data-action=pin]').hidden = info.login !== 'pin';
        form.querySelector('[data-action=remote-login]').hidden = info.authorized;
        form.querySelector('[data-action=remote-cancel]').hidden = !['opening','scan','scanned','pin'].includes(info.login);
      }
    }
  } catch {
    for (const item of document.querySelectorAll('.status')) item.textContent = '暂时无法读取账号状态';
  }
}
const qqForm = document.getElementById('qq-settings');
const qqCode = qqForm.elements.setupCode;
const qqFields = document.getElementById('qq-fields');
const qqFeedback = qqForm.querySelector('output');
let qqSaving = false;
function updateQqFields() {
  qqFields.disabled = qqSaving || !/^[a-f0-9]{32}$/i.test(qqCode.value.trim());
}
qqCode.addEventListener('input', updateQqFields);
qqForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (qqFields.disabled) return;
  const action = event.submitter?.value === 'pair' ? 'pair' : 'save';
  const payload = action === 'pair' ? { setupCode: qqCode.value } : Object.fromEntries(new FormData(qqForm));
  qqSaving = true;
  updateQqFields();
  try {
    const result = await api('/api/accounts/qq/' + action, payload);
    if (action === 'pair') {
      qqCode.value = '';
      qqFeedback.textContent = '请在五分钟内私聊发送给 QQ 机器人：' + result.message;
    } else {
      qqForm.reset();
      qqFeedback.textContent = result.saved ? '已保存。运行中的伴侣下次启动时读取。' : '没有填写新设置。';
    }
    await refresh();
  } catch (error) {
    qqFeedback.textContent = error.message;
  } finally {
    qqSaving = false;
    updateQqFields();
  }
});
for (const form of document.querySelectorAll('[data-platform]')) {
  const platform = form.dataset.platform;
  const output = form.querySelector('[data-feedback]');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const pin = form.querySelector('[data-action=pin]');
    if (pin && !pin.hidden) pin.click();
  });
  async function run(button, work) {
    button.disabled = true;
    try { output.textContent = await work(); await refresh(); }
    catch (error) { output.textContent = error.message; }
    finally { button.disabled = false; }
  }
  for (const button of form.querySelectorAll('[data-action]')) {
    button.addEventListener('click', () => void run(button, async () => {
      const action = button.dataset.action;
      const code = action === 'pin' ? form.elements.code : null;
      const result = await api('/api/accounts/'+platform+'/'+action, code ? {code:code.value} : {});
      if (code) { code.value = ''; return '已提交，请在手机上确认。'; }
      if (action === 'login') return '请在 Ubuntu 浏览器里登录，完成后关掉登录窗口。';
      if (action === 'remote-login') return '正在准备扫码图，显示后请用手机扫描。';
      if (action === 'remote-cancel') return '已取消扫码。';
      return labels[result.login];
    }));
  }
}
const preferences = document.getElementById('preferences');
const available = preferences.querySelector('fieldset');
const feedback = preferences.querySelector('output');
const inputs = preferences.elements;
function showPreferences(state) {
  inputs.mode.value = state.reply.mode;
  inputs.allowMultiMessage.checked = state.reply.allowMultiMessage;
  inputs.typingEnabled.checked = state.reply.typingEnabled;
  inputs.inboundDebounceMs.value = state.reply.inboundDebounceMs;
  const sendStatus = document.getElementById('send-status');
  if (sendStatus) sendStatus.value = state.dialogueSending ? '已开启' : '已关闭';
}
api('/api/preferences').then((state) => {
  showPreferences(state);
  available.disabled = false;
  feedback.textContent = '';
}).catch((error) => { feedback.textContent = error.message; });
preferences.addEventListener('submit', async (event) => {
  event.preventDefault();
  const reply = { mode: inputs.mode.value, allowMultiMessage: inputs.allowMultiMessage.checked,
    typingEnabled: inputs.typingEnabled.checked, inboundDebounceMs: inputs.inboundDebounceMs.valueAsNumber };
  available.disabled = true;
  try { showPreferences(await api('/api/preferences', reply)); feedback.textContent = '回复设置已保存。'; }
  catch (error) { feedback.textContent = error.message; }
  finally { available.disabled = false; }
});
void refresh();
setInterval(refresh, 5000);
</script>
</html>`
}
