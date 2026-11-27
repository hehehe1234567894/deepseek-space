import { accountTerminalCommands } from './terminal-commands.js'

const memoryFields = `
<label>类别<input name="category" value="事实" maxlength="40" required></label>
<label>记忆内容<textarea name="content" maxlength="2000" required></textarea></label>
<label>标签（逗号分隔）<input name="tags" maxlength="250"></label>
<label>重要性<input name="importance" type="number" min="1" max="10" value="5" required></label>
`

export function renderCompanionSection(nonce: string): string {
  const { config } = accountTerminalCommands()
  return `
<section id="companion-settings" aria-labelledby="companion-title">
<h2 id="companion-title">伴侣设置</h2>
<details open>
<summary>记忆库</summary>
<form id="memory-search"><label>搜索内容或标签<input name="query" maxlength="200"></label><button>搜索</button></form>
<ul id="memory-results"></ul>
<form id="memory-create" method="post">
${memoryFields}
<button>新增记忆</button>
</form>
<output id="memory-feedback" aria-live="polite"></output>
<dialog id="memory-editor" aria-labelledby="memory-edit-title">
<h3 id="memory-edit-title">编辑记忆</h3>
<form id="memory-edit" method="post">
${memoryFields}
<div class="actions"><button type="submit">保存修改</button><button id="memory-edit-cancel" class="secondary" type="button">取消</button></div>
<output id="memory-edit-feedback" aria-live="polite"></output>
</form>
</dialog>
</details>
<details id="model-settings">
<summary>回复模型</summary>
<form data-settings="model-key" method="post" autocomplete="off">
<label>DeepSeek API Key<input name="apiKey" type="password" autocomplete="new-password" maxlength="512" required></label>
<p id="model-status"></p>
<button>保存模型 Key</button>
<output aria-live="polite"></output>
</form>
</details>
<details>
<summary>人格与性格</summary>
<form data-settings="persona" method="post">
<label>名字<input name="name" maxlength="80" required></label>
<label>角色<input name="role" maxlength="240" required></label>
<label>说话风格（每行一项）<textarea name="style" maxlength="2000"></textarea></label>
<label>性格特点（每行一项）<textarea name="coreTraits" maxlength="2000"></textarea></label>
<button>保存人格</button>
<output aria-live="polite"></output>
</form>
</details>
<details>
<summary>行为和故事</summary>
<form data-settings="features" method="post">
<label><input name="ambientLifeEvents" type="checkbox"> 生成日常故事</label>
<label><input name="memoryConsolidation" type="checkbox"> 自动整理长期记忆</label>
<button>保存行为设置</button>
<output aria-live="polite"></output>
</form>
<h3>日程</h3><ul id="persona-schedule"></ul>
<h3>背景故事</h3><ul id="persona-backstory"></ul>
<h3>近期故事</h3><ul id="persona-timeline"></ul>
</details>
<details>
<summary>Laya</summary>
<form data-settings="laya" method="post">
<label><input name="enabled" type="checkbox"> 启用 Laya System 1</label>
<label>本机服务地址<input name="baseUrl" type="url" maxlength="512" placeholder="http://127.0.0.1:8000"></label>
<label>接口路径<input name="endpointPath" maxlength="160" placeholder="/v1/systemone"></label>
<label>超时（毫秒）<input name="timeoutMs" type="number" min="200" max="30000" required></label>
<p id="laya-auth"></p>
<button>保存 Laya 设置</button>
<output aria-live="polite"></output>
</form>
</details>
<details>
<summary>QQ 空间</summary>
<form data-settings="qzone" method="post">
<label><input name="enabled" type="checkbox"> 启用 QQ 空间浏览器功能</label>
<p id="qzone-status"></p>
<p>发布和观察模式由终端配置。<code>${config}</code></p>
<button>保存 QQ 空间设置</button>
<output aria-live="polite"></output>
</form>
</details>
<details>
<summary>语音识别与发送</summary>
<form data-settings="speech" method="post" autocomplete="off">
<label><input name="enabled" type="checkbox"> 启用语音功能</label>
<label><input name="replyWithVoice" type="checkbox"> 收到 QQ OneBot 语音时优先用语音回复</label>
<label>供应商<select name="provider">
<option value="deepseek">DeepSeek 官方</option>
<option value="openai">OpenAI 语音接口</option>
<option value="custom">自定义兼容接口</option>
</select></label>
<label data-custom-speech hidden>自定义服务地址<input name="baseUrl" type="url" maxlength="512" placeholder="https://your-service.example/v1"></label>
<label data-deepseek-voice>音色<select name="deepseekVoice"><option value="stella">Stella</option><option value="tide">Tide</option></select></label>
<div data-compat-speech hidden>
<label>识别模型<input name="transcriptionModel" maxlength="100" placeholder="gpt-transcribe"></label>
<label>合成模型<input name="synthesisModel" maxlength="100" placeholder="gpt-4o-mini-tts"></label>
<label>音色<input name="voice" maxlength="80" placeholder="alloy"></label>
</div>
<label>API Key<input name="apiKey" type="password" autocomplete="new-password" maxlength="512" placeholder="留空使用已有配置"></label>
<p id="speech-auth"></p>
<p>DeepSeek 官方预设可以复用服务器上的 DeepSeek API Key。语音回复由 AI 合成。</p>
<button>保存语音设置</button>
<output aria-live="polite"></output>
</form>
</details>
<p id="companion-feedback" role="status">正在读取伴侣设置…</p>
</section>
<style nonce="${nonce}">
#companion-settings{margin-top:16px}
#companion-settings details{border-top:1px solid #dce2ed;padding:10px 0}
#companion-settings summary{cursor:pointer;font-weight:600}
#companion-settings textarea{display:block;width:100%;min-height:76px;padding:8px;font:inherit;border:1px solid #a9b6ca;border-radius:6px;margin-top:4px}
#memory-results{list-style:none;padding:0;max-height:380px;overflow:auto}
#memory-results li{margin:8px 0;padding:10px 0;border-bottom:1px solid #dce2ed}
#memory-results p{white-space:pre-wrap;overflow-wrap:anywhere}
#memory-editor{width:min(540px,calc(100% - 24px));max-height:calc(100% - 24px);border:1px solid #d5dff0;border-radius:14px;padding:20px;color:inherit}
#memory-editor::backdrop{background:#19294288}
#memory-editor h3{margin:0 0 10px}
</style>
<script nonce="${nonce}">
(() => {
const page = document.getElementById('companion-settings');
const find = (selector) => page.querySelector(selector);
const forms = Object.fromEntries([...page.querySelectorAll('[data-settings]')].map(form => [form.dataset.settings,form]));
const search = find('#memory-search'), add = find('#memory-create'), memoryFeedback = find('#memory-feedback');
const editor = find('#memory-editor'), edit = find('#memory-edit'), editFeedback = find('#memory-edit-feedback');
let editing;
async function request(url, body) {
  const options = body === undefined ? {} : {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)};
  const response = await fetch(url, {...options,signal:AbortSignal.timeout(20_000)});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '读取失败');
  return data;
}
const list = (selector, values, emptyLabel) => {
  find(selector).replaceChildren(...(values.length ? values : [emptyLabel]).map(value => {
    const item = document.createElement('li'); item.textContent = value; return item;
  }));
};
function showSpeechFields() {
  const provider = forms.speech.elements.provider.value;
  find('[data-custom-speech]').hidden = provider !== 'custom';
  find('[data-compat-speech]').hidden = provider === 'deepseek';
  find('[data-deepseek-voice]').hidden = provider !== 'deepseek';
}
async function overview(section) {
  const data = await request('/api/companion');
  if (!section || section === 'model-key') {
    find('#model-status').textContent = data.model.keyConfigured ? 'DeepSeek API Key 已配置。' : 'DeepSeek API Key 待配置。';
  }
  if (!section || section === 'persona') {
    const f = forms.persona.elements;
    f.name.value = data.persona.identity.name; f.role.value = data.persona.identity.role;
    f.style.value = data.persona.identity.style.join('\\n'); f.coreTraits.value = data.persona.coreTraits.join('\\n');
    list('#persona-schedule', data.persona.dailySchedule.map(item => item.startHour+':00–'+item.endHour+':00 '+item.phase+' · '+item.activity), '暂无日程。');
  }
  if (!section || section === 'features') {
    const f = forms.features.elements;
    f.ambientLifeEvents.checked = data.behavior.ambientLifeEvents;
    f.memoryConsolidation.checked = data.behavior.memoryConsolidation;
    list('#persona-backstory', data.stories.backstory, '暂无背景故事。');
    list('#persona-timeline', data.stories.timeline.map(item => item.title + ' · ' + item.summary), '暂无近期故事。');
  }
  if (!section || section === 'laya') {
    Object.entries(data.laya).forEach(([key,value]) => {
      const input = forms.laya.elements[key];
      if (input) { if (typeof value === 'boolean') input.checked = value; else input.value = value; }
    });
    find('#laya-auth').textContent = data.laya.keyConfigured ? '已配置服务令牌。' : '当前服务未配置令牌。';
  }
  if (!section || section === 'qzone') {
    forms.qzone.elements.enabled.checked = data.qqSpace.enabled;
    find('#qzone-status').textContent = data.qqSpace.observeMode ? '观察模式。' : data.qqSpace.postingEnabled ? '终端已开启公开发布。' : '公开发布已关闭。';
  }
  if (!section || section === 'speech') {
    const f = forms.speech.elements;
    Object.entries(data.speech).forEach(([key,value]) => {
      const input = f[key];
      if (input) { if (typeof value === 'boolean') input.checked = value; else input.value = value; }
    });
    f.deepseekVoice.value = data.speech.voice === 'tide' ? 'tide' : 'stella';
    find('#speech-auth').textContent = data.speech.keyConfigured ? 'API Key 已配置。' : 'API Key 待配置。';
    showSpeechFields();
  }
}
forms.speech.elements.provider.addEventListener('change', showSpeechFields);
for (const [section, form] of Object.entries(forms)) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const f = form.elements;
    const fields = Object.fromEntries(new FormData(form));
    for (const checkbox of form.querySelectorAll('input[type=checkbox]')) fields[checkbox.name] = checkbox.checked;
    if (section === 'laya') fields.timeoutMs = f.timeoutMs.valueAsNumber;
    if (section === 'speech') {
      if (fields.provider === 'deepseek') fields.voice = fields.deepseekVoice;
      delete fields.deepseekVoice;
    }
    const submit = form.querySelector('button'), output = form.querySelector('output');
    submit.disabled = true;
    try {
      await request('/api/companion/'+section, fields);
      if (section === 'speech' || section === 'model-key') f.apiKey.value = '';
      output.textContent = section === 'features' ? '行为设置已保存。' : '已保存。伴侣下次启动时读取。';
      await overview(section);
    } catch (error) { output.textContent = error.message; }
    finally { submit.disabled = false; }
  });
}
let memoryVersion = 0;
async function showMemories() {
  const version = ++memoryVersion;
  const data = await request('/api/memories?q='+encodeURIComponent(search.elements.query.value.trim()));
  if (version !== memoryVersion) return;
  const items = data.memories.map(memory => {
    const li = document.createElement('li');
    const title = document.createElement('strong'); title.textContent = memory.category + ' · 重要性 ' + memory.importance;
    const content = document.createElement('p'); content.textContent = memory.content;
    const labels = document.createElement('p'); labels.textContent = memory.tags.join('、');
    const editButton = document.createElement('button');
    editButton.type = 'button'; editButton.className = 'secondary'; editButton.textContent = '编辑';
    editButton.addEventListener('click', () => {
      editing = memory;
      editFeedback.textContent = '';
      const fields = edit.elements;
      fields.category.value = memory.category;
      fields.content.value = memory.content;
      fields.importance.value = memory.importance;
      fields.tags.value = memory.tags.join('，');
      editor.showModal();
      fields.content.focus();
    });
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'secondary'; remove.textContent = '删除';
    remove.addEventListener('click', async () => {
      if (!window.confirm('从长期记忆中删除这一条？')) return;
      remove.disabled = true;
      try {
        await request('/api/memories/'+memory.id+'/delete', {});
        memoryFeedback.textContent = '记忆已删除。';
        await showMemories();
      } catch (error) { memoryFeedback.textContent = error.message; remove.disabled = false; }
    });
    li.append(title, content);
    if (memory.tags.length) li.append(labels);
    const actions = document.createElement('div'); actions.className = 'actions';
    actions.append(editButton, remove);
    li.append(actions);
    return li;
  });
  if (!items.length) { const empty = document.createElement('li'); empty.textContent = '没有匹配的记忆。'; items.push(empty); }
  find('#memory-results').replaceChildren(...items);
}
find('#memory-edit-cancel').addEventListener('click', () => editor.close());
editor.addEventListener('close', () => { editing = undefined; edit.reset(); });
edit.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = edit.querySelector('button[type=submit]');
  if (!editing || button.disabled) return;
  const selected = editing;
  const fields = Object.fromEntries(new FormData(edit));
  fields.importance = edit.elements.importance.valueAsNumber;
  fields.updatedAt = selected.updatedAt;
  button.disabled = true;
  try {
    await request('/api/memories/'+selected.id+'/edit', fields);
    if (editing === selected) editor.close();
    memoryFeedback.textContent = '记忆已更新。';
    await showMemories();
  } catch (error) { editFeedback.textContent = error.message; }
  finally { button.disabled = false; }
});
search.addEventListener('submit', (event) => {
  event.preventDefault(); memoryFeedback.textContent = '';
  void showMemories().catch(error => { memoryFeedback.textContent = error.message; });
});
add.addEventListener('submit', async (event) => {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(add)), button = add.querySelector('button');
  fields.importance = add.elements.importance.valueAsNumber;
  button.disabled = true;
  try {
    await request('/api/memories', fields);
    add.reset();
    search.reset();
    memoryFeedback.textContent = '记忆已新增。';
    await showMemories();
  } catch (error) { memoryFeedback.textContent = error.message; }
  finally { button.disabled = false; }
});
void overview().then(() => { find('#companion-feedback').textContent = ''; })
  .catch(error => { find('#companion-feedback').textContent = error.message; });
void showMemories().catch(error => { memoryFeedback.textContent = error.message; });
})();
</script>`
}
