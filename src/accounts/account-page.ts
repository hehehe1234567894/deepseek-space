import { ACCOUNT_FIELDS, PANEL_CONTACT_FIELDS } from './account-settings.js'
import { renderDialogueSection } from './dialogue-page.js'
import { renderCompanionSection } from './companion-page.js'
import { accountTerminalCommands } from './terminal-commands.js'

const names = { bilibili: 'B 站', douyin: '抖音' }

function qqField({ key, label, secret, options }: (typeof ACCOUNT_FIELDS.qq)[number]): string {
  const input = options
    ? `<select name="${key}"><option value="">保留原设置</option>${options.map(({ value, label }) => `<option value="${value}">${label}</option>`).join('')}</select>`
    : `<input name="${key}" type="${secret || key === 'ownerId' || key === 'officialAppId' ? 'password' : 'text'}" autocomplete="off" maxlength="512">`
  return `<label>${label}${input}</label>`
}

export function renderAccountPage(nonce: string, dialogues = false, port = 3790): string {
  const commands = accountTerminalCommands()
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>设置与账号 · DeepSeek Space</title>
<style nonce="${nonce}">
  *{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:#f4f5f8;color:#192238;font:16px/1.55 system-ui,sans-serif}
  main{max-width:1216px;margin:auto;padding:24px clamp(12px,3vw,32px) 40px}h1{font-size:1.48rem;margin:0;letter-spacing:-.018em}h2{font-size:1.15rem;margin:0 0 8px}#account-heading{margin:0 0 13px}
  .panel-header{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;margin:0 0 16px}
  .panel-header>div{display:flex;flex-wrap:wrap;align-items:baseline;gap:3px 10px}
  .panel-header>div>span{color:#62728b;font-size:.8rem}
  .panel-tabs{display:flex;gap:4px;align-items:center;border:1px solid #dce3ee;border-radius:11px;background:#eaf0f8;padding:4px}
  .panel-tabs button{border:1px solid transparent;background:transparent;color:#435b7c;padding:6px 15px;border-radius:7px;white-space:nowrap}
  .panel-tabs button[aria-selected=true]{background:white;color:#21478f;border-color:#dbe4f1;box-shadow:0 2px 6px #264b7513;font-weight:680}
  .panel-tabs button:focus-visible{outline:2px solid #6e91d9;outline-offset:1px}
  p{margin:6px 0 12px;color:#46546c}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,385px),1fr));gap:14px;margin:0 0 14px}
  section{background:white;border:1px solid #dce2ed;border-radius:14px;padding:17px}label{display:block;font-size:.9rem;margin:10px 0}
  #qq-options{margin-top:12px;padding-top:8px;border-top:1px solid #e3e9f1}#qq-options summary{cursor:pointer;color:#34588c;font-weight:620;font-size:.91rem}
  #qq-options details{margin:8px 0}#qq-options details summary{font-weight:540}
  #view-accounts .status{background:#f2f6fd;border-radius:7px;padding:6px 8px;color:#365477}
  #view-accounts .status[data-ready=true]{background:#edf7f1;color:#245b41}
  .account-model-link{font-size:.84rem;color:#315b9c}
  @media(max-width:540px){main{padding-top:15px}.panel-header{gap:10px}.panel-tabs{width:100%}.panel-tabs button{flex:1}}
  input:not([type=checkbox]),select{display:block;width:100%;font:inherit;color:inherit;background:white;padding:8px;margin-top:4px;border:1px solid #a9b6ca;border-radius:6px}
  input:disabled,select:disabled{color:#566178;background:#eef0f4;cursor:not-allowed}fieldset{margin:0;padding:0;border:0;min-width:0}fieldset:disabled, .terminal-only{color:#566178}code{overflow-wrap:anywhere;color:#25416c;background:#eef0f4;border-radius:4px;padding:2px 4px}
  button{font:inherit;font-size:.9rem;color:white;background:#2452a2;border:1px solid #2452a2;border-radius:6px;padding:6px 10px;cursor:pointer}
  button.secondary{background:white;color:#2452a2}button:disabled{opacity:.55;cursor:wait}.actions{display:flex;flex-wrap:wrap;gap:8px}
  .qr{display:block;padding:12px;margin-top:8px;background:white;border:1px solid #dce2ed;border-radius:8px;width:fit-content}.qr[hidden]{display:none}.qr img{display:block;min-width:145px;height:auto;max-width:245px}.status{display:block;color:#344764;font-size:.88rem;margin:8px 0}output{display:block;color:#25416c;min-height:1.5em;margin-top:8px}
  .library{margin-top:16px}#sticker-library{list-style:none;padding:0}#sticker-library form{display:flex;gap:8px;align-items:end;flex-wrap:wrap}#sticker-library label{flex:1;margin:0}
</style>
<main>
<header class="panel-header">
  <div><h1>DeepSeek Space</h1><span>本机面板</span></div>
  <nav class="panel-tabs" role="tablist" aria-label="面板导航">
    ${dialogues ? '<button type="button" role="tab" id="tab-dialogues" aria-controls="view-dialogues" aria-selected="true" data-panel-tab="dialogues">对话</button>' : ''}
    <button type="button" role="tab" id="tab-accounts" aria-controls="view-accounts" aria-selected="${!dialogues}" data-panel-tab="accounts">账号</button>
    <button type="button" role="tab" id="tab-companion" aria-controls="view-companion" aria-selected="false" data-panel-tab="companion">伴侣</button>
  </nav>
</header>
${dialogues ? `<div id="view-dialogues" role="tabpanel" aria-labelledby="tab-dialogues" data-panel-view="dialogues">${renderDialogueSection(nonce)}</div>` : ''}
<div id="view-accounts" role="tabpanel" aria-labelledby="tab-accounts" data-panel-view="accounts" ${dialogues ? 'hidden' : ''}>
<h2 id="account-heading">账号绑定</h2>
<div class="grid" aria-labelledby="account-heading">
<section>
<h2>QQ</h2>
<span class="status" id="status-qq">正在读取状态…</span>
<a class="account-model-link" href="#model-settings">配置回复模型</a>
<form id="qq-contact" method="post" hidden>
<fieldset disabled>
<label>本机 OneBot WebSocket 地址<input name="onebotWsUrl" type="url" maxlength="512" placeholder="ws://127.0.0.1:3001" required></label>
<button type="submit">保存 WebSocket 地址</button>
</fieldset>
<output aria-live="polite"></output>
</form>
<p id="qq-remote-address" hidden>外部 OneBot 地址在终端设置。<code>${commands.accounts} setup-qq external</code></p>
<details id="qq-options">
<summary>QQ 私聊对象与高级接入</summary>
<form id="qq-settings" method="post" autocomplete="off">
<label>终端授权码<input name="setupCode" type="password" maxlength="32" autocomplete="off" required></label>
<p>在运行 DeepSeek Space 的终端执行 <code>${commands.accounts} qq-panel-code</code>。授权码十分钟有效，每次保存或生成绑定码使用一次。</p>
<fieldset id="qq-fields" disabled>
${qqField(ACCOUNT_FIELDS.qq.find(({ key }) => key === 'mode')!)}
<fieldset data-qq-mode="onebot_v11">
${qqField(ACCOUNT_FIELDS.qq.find(({ key }) => key === 'ownerId')!)}
<p>主人 QQ 号是用来给伴侣发私聊的号码。</p>
<details><summary>其他 OneBot 连接项</summary>
${ACCOUNT_FIELDS.qq.filter(({ key }) => ['onebotHttpUrl', 'onebotReverseWsPort', 'onebotAccessToken'].includes(key)).map(qqField).join('')}
</details>
</fieldset>
<fieldset data-qq-mode="official_v2" hidden disabled>
${ACCOUNT_FIELDS.qq.filter(({ key }) => key.startsWith('official')).map(qqField).join('')}
<p>腾讯回调通过验证后，可以生成官方机器人绑定码。</p>
</fieldset>
<div class="actions">
<button type="submit" value="save">保存 QQ 设置</button>
<button type="submit" value="pair" class="secondary" data-qq-mode="official_v2" hidden disabled>生成官方机器人绑定码</button>
</div>
</fieldset>
<output aria-live="polite"></output>
</form>
<p>保存后，伴侣下次启动时读取。官方绑定码也可在终端生成 <code>${commands.accounts} pair-qq</code>。</p>
</details>
</section>
${(['bilibili', 'douyin'] as const).map((platform) => `
<section>
<h2>${names[platform]}</h2>
<span class="status" id="status-${platform}">正在读取状态…</span>
<form data-platform="${platform}" method="post" autocomplete="off">
<fieldset data-contacts disabled>
${ACCOUNT_FIELDS[platform].filter(({ key }) => PANEL_CONTACT_FIELDS[platform].includes(key)).map(({ key, label }) => `<label>${label}<input name="${key}" maxlength="512"${platform === 'bilibili' ? ' inputmode="numeric" pattern="[0-9]*"' : ''}></label>`).join('')}
<button type="button" data-action="contact">保存联系人</button>
</fieldset>
<fieldset disabled aria-label="仅终端可以修改">
<label>登录凭据<input value="通过平台扫码授权"></label>
</fieldset>
<p>修改账号设置 <code>${commands.accounts} ${platform}</code>。伴侣下次启动时读取。</p>
<div class="actions">
<button class="secondary" type="button" data-action="remote-login">远程扫码</button><button class="secondary" type="button" data-action="login">打开 Ubuntu 浏览器</button><button class="secondary" type="button" data-action="verify" aria-label="刷新${names[platform]}登录状态">刷新</button>
<button class="secondary" type="button" data-action="remote-cancel" hidden>取消扫码</button>
</div>
<div class="qr" id="qr-${platform}" hidden>
  <img alt="${names[platform]} 官方扫码登录二维码">
</div>
${platform === 'douyin' ? '<div id="douyin-verification" hidden><p>请在手机或原浏览器完成平台要求的验证码验证，再确认保存。浏览器窗口会为此次登录保留。</p><button type="button" class="secondary" data-action="remote-confirm">验证完成，保存并关闭</button></div>' : ''}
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
</div>
<div id="view-companion" role="tabpanel" aria-labelledby="tab-companion" data-panel-view="companion" hidden>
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
<section class="library" aria-labelledby="sticker-heading">
<h2 id="sticker-heading">表情包库</h2>
<ul id="sticker-library" hidden></ul>
<p id="sticker-empty">还没有登记表情包。</p>
<output id="sticker-feedback" aria-live="polite"></output>
<p>在终端配置文件的 <code>stickers</code> 中登记素材。<code>${commands.config}</code></p>
</section>
${renderCompanionSection(nonce)}
</div>
</main>
<script nonce="${nonce}">
const labels = {scan:'请用对应平台 App 扫描二维码',scanned:'已扫码，请在手机上确认',pin:'请输入微信手机端显示的确认数字',verifying:'等待人工验证或登录确认',challenge:'平台要求人工安全验证，请使用打开的浏览器',expired:'登录已超时，可以重新开始',unverified:'正在读取登录状态',opening:'正在启动登录浏览器',manual:'请在 Ubuntu 浏览器完成登录，然后关闭窗口',checking:'正在刷新登录状态',timeout:'浏览器响应超时，请稍后重试',closed:'登录窗口已关闭，可以刷新状态',saved:'已保存登录信息',missing:'尚未登录',unavailable:'浏览器不可用，或登录资料正在由另一实例使用'};
async function api(path, body) {
  const options = body === undefined ? {} : {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)};
  const response = await fetch(path, {...options,signal:AbortSignal.timeout(25_000)});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作失败');
  return data;
}
const filledContacts = new Set();
const qqContact = document.getElementById('qq-contact');
let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const state = await api('/api/accounts');
    for (const platform of ['qq','bilibili','douyin','wechat']) {
      const info = state[platform];
      const detail = platform === 'qq'
        ? (info.mode === 'official_v2'
          ? (info.officialReady ? '官方机器人设置已填写，可以生成绑定码' : '官方机器人设置不完整')
          : (info.connection === 'online' ? 'QQ 已登录 · OneBot 已连接'
            : info.connection === 'unreachable' ? 'OneBot 暂未连通，请检查 NapCat 登录状态'
              : info.oneBotConfigured ? '已配置 OneBot 连接方式' + (info.oneBotReversePort ? ' · 反向端口 ' + info.oneBotReversePort : '') : '请核对 QQ 消息通道配置'))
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
      const badge = document.getElementById('status-'+platform);
      badge.dataset.ready = String(info.connection === 'online' || info.login === 'saved' || !!info.authorized);
      badge.textContent = platform === 'wechat'
        ? (info.authorized ? '授权已保存' : info.login === 'unverified' ? '等待授权' : detail)
        : (info.ownerConfigured ? '已设置联系人' : '未设置联系人') + ' · ' + detail;
      if (platform === 'wechat') {
        document.getElementById('wechat-code').hidden = info.login !== 'pin';
        const form = document.querySelector('[data-platform=wechat]');
        form.querySelector('[data-action=pin]').hidden = info.login !== 'pin';
        form.querySelector('[data-action=remote-login]').hidden = info.authorized;
        form.querySelector('[data-action=remote-cancel]').hidden = !['opening','scan','scanned','pin'].includes(info.login);
      }
      if (platform === 'qq') {
        qqConfiguredMode = info.mode;
        updateQqMode();
        qqContact.hidden = !info.oneBotAddressEditable;
        qqContact.querySelector('fieldset').disabled = !info.oneBotAddressEditable;
        document.getElementById('qq-remote-address').hidden = info.mode !== 'onebot_v11' || info.oneBotAddressEditable;
        if (!filledContacts.has(platform)) qqContact.elements.onebotWsUrl.value = info.oneBotAddress;
      }
      if (platform === 'bilibili' || platform === 'douyin') {
        const form = document.querySelector('[data-platform='+platform+']');
        if (!filledContacts.has(platform)) {
          form.elements.ownerUid.value = info.ownerUid;
          if (platform === 'douyin') form.elements.ownerName.value = info.ownerName;
          form.querySelector('[data-contacts]').disabled = false;
        }
        form.querySelector('[data-action=remote-cancel]').hidden = !info.remoteLoginActive;
      }
      filledContacts.add(platform);
      if (platform === 'douyin') document.getElementById('douyin-verification').hidden = info.login !== 'verifying';
    }
    renderStickerLibrary(state.stickers || []);
  } catch {
    for (const item of document.querySelectorAll('.status')) item.textContent = '暂时无法读取账号状态';
  } finally {
    refreshing = false;
  }
}
function renderStickerLibrary(entries) {
  const library = document.getElementById('sticker-library');
  const version = JSON.stringify(entries);
  if (library.dataset.version === version) return;
  library.dataset.version = version;
  library.replaceChildren(...entries.map((entry) => {
    const item = document.createElement('li'), form = document.createElement('form');
    const label = document.createElement('label'), input = document.createElement('input');
    input.value = entry.label; input.maxLength = 80;
    label.textContent = entry.id;
    label.append(input);
    const button = document.createElement('button');
    button.type = 'submit'; button.className = 'secondary'; button.textContent = '保存标注';
    form.append(label,button);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const feedback = document.getElementById('sticker-feedback');
      button.disabled = true;
      try {
        await api('/api/companion/sticker-labels', {id:entry.id,label:input.value});
        feedback.textContent = '标注已保存。伴侣下次启动时读取。';
        await refresh();
      } catch (error) { feedback.textContent = error.message; }
      finally { button.disabled = false; }
    });
    item.append(form);
    return item;
  }));
  library.hidden = !entries.length;
  document.getElementById('sticker-empty').hidden = Boolean(entries.length);
}
qqContact.addEventListener('submit', async (event) => {
  event.preventDefault();
  const fieldset = qqContact.querySelector('fieldset');
  if (fieldset.disabled) return;
  const url = qqContact.elements.onebotWsUrl.value;
  const output = qqContact.querySelector('output');
  fieldset.disabled = true;
  try {
    const result = await api('/api/accounts/qq/contact', {onebotWsUrl:url});
    output.textContent = result.tokenCleared
      ? '地址已保存。请为新的 OneBot 地址重新配置令牌，再重启伴侣。'
      : '地址已保存。伴侣下次启动时读取。';
    await refresh();
  } catch (error) {
    output.textContent = error.message;
  } finally {
    fieldset.disabled = qqContact.hidden;
  }
});
const qqForm = document.getElementById('qq-settings');
const qqCode = qqForm.elements.setupCode;
const qqFields = document.getElementById('qq-fields');
const qqFeedback = qqForm.querySelector('output');
let qqSaving = false;
let qqConfiguredMode = 'onebot_v11';
function updateQqMode() {
  const selected = qqForm.elements.mode.value || qqConfiguredMode;
  for (const group of qqForm.querySelectorAll('[data-qq-mode]')) {
    group.hidden = group.dataset.qqMode !== selected;
    group.disabled = group.hidden;
  }
}
function updateQqFields() {
  qqFields.disabled = qqSaving || !/^[a-f0-9]{32}$/i.test(qqCode.value.trim());
  updateQqMode();
}
qqCode.addEventListener('input', updateQqFields);
qqForm.elements.mode.addEventListener('change', updateQqMode);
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
      const fields = action === 'contact' ? Object.fromEntries(new FormData(form)) : code ? {code:code.value} : {};
      const result = await api('/api/accounts/'+platform+'/'+action, fields);
      if (code) { code.value = ''; return '已提交，请在手机上确认。'; }
      if (action === 'contact') return '联系人已保存。伴侣下次启动时读取。';
      if (action === 'login') return '请在 Ubuntu 浏览器里登录，完成后关掉登录窗口。';
      if (action === 'remote-login') return '扫码请求已提交。';
      if (action === 'remote-cancel') return '已取消登录。';
      if (action === 'remote-confirm') return '已确认。达到平台登录条件后会保存并关闭。';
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
const panelTabs = [...document.querySelectorAll('[data-panel-tab]')];
const panelViews = [...document.querySelectorAll('[data-panel-view]')];
function activatePanel(name) {
  const selected = panelTabs.find((button) => button.dataset.panelTab === name) || panelTabs[0];
  for (const button of panelTabs) {
    button.setAttribute('aria-selected', String(button === selected));
    button.tabIndex = button === selected ? 0 : -1;
  }
  for (const view of panelViews) view.hidden = view.dataset.panelView !== selected.dataset.panelTab;
  if (selected.dataset.panelTab === 'accounts') void refresh();
  window.dispatchEvent(new Event('account-tab-change'));
}
function selectPanel(button) {
  window.history.replaceState(null, '', '#' + button.dataset.panelTab);
  activatePanel(button.dataset.panelTab);
}
for (const [index, button] of panelTabs.entries()) {
  button.addEventListener('click', () => selectPanel(button));
  button.addEventListener('keydown', (event) => {
    const next = ({ArrowRight:index+1,ArrowLeft:index-1,Home:0,End:panelTabs.length-1})[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = panelTabs[(next + panelTabs.length) % panelTabs.length];
    selectPanel(target);
    target.focus();
  });
}
function openPanelFromHash() {
  const name = window.location.hash.slice(1);
  activatePanel(name === 'model-settings' ? 'companion' : name);
  if (name === 'model-settings') {
    const model = document.getElementById('model-settings');
    model.open = true;
    model.scrollIntoView({block:'nearest'});
  }
}
window.addEventListener('hashchange', openPanelFromHash);
openPanelFromHash();
setInterval(() => { if (!document.getElementById('view-accounts').hidden) void refresh(); }, 5000);
</script>
</html>`
}
