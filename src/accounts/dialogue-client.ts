export const dialogueClient = String.raw`
(() => {
  const root = document.getElementById('harness-dialogues');
  const find = (id) => root.querySelector('#' + id);
  const catalog = find('dialogue-sessions'), filter = find('session-filter');
  const thread = find('dialogue-scroll'), messages = find('messages'), older = find('older');
  const searchForm = find('dialogue-search'), searchInput = find('dialogue-query');
  const composer = find('composer'), input = find('text'), feedback = find('feedback');
  const empty = find('dialogue-empty'), continuation = find('continuation');
  const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
  const fullDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
  const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  let sessions = [], conversation, maySend = false, catalogBusy = false, messageRequest, sending = false;
  let catalogKey = '', continuationKey = '';

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  const folded = (value) => value.normalize('NFKC').toLocaleLowerCase();
  const validTime = (value) => Number.isFinite(value) && value > 0 && value <= 8640000000000000;
  const sessionName = (session) => session.title || '会话 ' + session.id.slice(-8);
  const nearEnd = () => thread.scrollHeight - thread.clientHeight - thread.scrollTop < 48;
  async function api(url, body, signal) {
    const options = body === undefined ? {} : {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)};
    const response = await fetch(url, {...options,signal:signal || AbortSignal.timeout(body === undefined ? 15_000 : 85_000)});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '读取失败');
    return data;
  }

  function renderCatalog() {
    const query = folded(filter.value.trim());
    const matches = sessions.filter((session) => !query || folded(
      [sessionName(session), session.preview || '', validTime(session.createdAt) ? shortDate.format(session.createdAt) : ''].join(' ')
    ).includes(query));
    const key = JSON.stringify([matches, conversation?.id, query]);
    if (key === catalogKey) return;
    catalogKey = key;
    const focused = catalog.contains(document.activeElement) ? document.activeElement.dataset.sessionId : undefined;
    const buttons = matches.map((session) => {
      const button = node('button', 'dialogue-session');
      button.type = 'button';
      button.dataset.sessionId = session.id;
      button.setAttribute('aria-pressed', String(session.id === conversation?.id));
      const line = node('span', 'dialogue-session-heading');
      const title = node('strong', '', sessionName(session));
      title.title = title.textContent;
      line.append(title);
      const at = session.lastMessageAt || session.createdAt;
      if (validTime(at)) {
        const date = node('time', '', shortDate.format(at));
        date.dateTime = new Date(at).toISOString();
        date.title = fullDate.format(at);
        line.append(date);
      }
      button.append(line);
      if (session.preview) button.append(node('span', 'dialogue-session-preview', session.preview));
      button.addEventListener('click', () => selectConversation(session.id, true));
      return button;
    });
    if (!buttons.length) buttons.push(node('p', 'dialogue-muted dialogue-catalog-empty', query ? '没有匹配的会话。' : '此项目暂无已保存的 Harness 会话。'));
    catalog.replaceChildren(...buttons);
    if (focused) buttons.find(button => button.dataset.sessionId === focused)?.focus({preventScroll:true});
    find('session-count').textContent = String(sessions.length);
  }

  function updateReader() {
    const active = conversation;
    const info = active?.details || sessions.find((session) => session.id === active?.id);
    find('reader-title').textContent = info ? sessionName(info) : '对话';
    const created = validTime(info?.createdAt) ? fullDate.format(info.createdAt) : '';
    find('reader-meta').textContent = active?.term
      ? (active.matches === undefined ? '正在查找消息…' : '找到 ' + active.matches + ' 条消息')
      : [created, typeof info?.total === 'number' ? info.total + ' 条消息' : ''].filter(Boolean).join(' · ');
    find('dialogue-find').disabled = !active;
    searchForm.hidden = !active || !active.searchOpen;
    composer.hidden = !maySend || !active || Boolean(active.term);
    composer.querySelector('button[type=submit]').disabled = sending;
    find('dialogue-mode').textContent = maySend ? '可文字续聊' : '只读';
    find('dialogue-access-hint').hidden = maySend;
    find('dialogue-latest').hidden = !active || nearEnd();
    older.hidden = !active?.more;
  }

  function appendMarked(target, text, highlighter) {
    if (!highlighter) {
      target.append(document.createTextNode(text));
      return;
    }
    let last = 0;
    for (const match of text.matchAll(highlighter)) {
      target.append(document.createTextNode(text.slice(last, match.index)), node('mark', '', match[0]));
      last = match.index + match[0].length;
    }
    target.append(document.createTextNode(text.slice(last)));
  }

  function inline(target, text, highlighter) {
    const tokens = /\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;
    let last = 0;
    for (const match of text.matchAll(tokens)) {
      appendMarked(target, text.slice(last, match.index), highlighter);
      if (match[1] || match[2]) {
        const part = node(match[1] ? 'code' : 'strong');
        appendMarked(part, match[1] || match[2], highlighter);
        target.append(part);
      } else {
        try {
          const url = new URL(match[4]);
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error();
          const link = node('a');
          link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
          appendMarked(link, match[3], highlighter);
          target.append(link);
        } catch { appendMarked(target, match[0], highlighter); }
      }
      last = match.index + match[0].length;
    }
    appendMarked(target, text.slice(last), highlighter);
  }

  function copyButton(label, text) {
    const button = node('button', 'dialogue-quiet', label);
    button.type = 'button';
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = '已复制';
        feedback.textContent = '已复制到剪贴板。';
        setTimeout(() => { if (button.isConnected) button.textContent = label; }, 1600);
      } catch { feedback.textContent = '无法访问剪贴板，可以选中文字手动复制。'; }
    });
    return button;
  }

  const fence = /^\s{0,3}(\x60{3,}|~{3,})\s*([a-z0-9_+.-]{0,24})\s*$/i;
  const heading = /^\s{0,3}(#{1,6})\s+(.+)$/;
  const listItem = /^\s{0,3}([*+-]|\d+[.)])\s+(.+)$/;
  const quote = /^\s{0,3}>\s?(.*)$/;
  function messageBody(text, term) {
    const body = node('div', 'dialogue-body');
    const escaped = term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
    const highlighter = escaped ? new RegExp(escaped, 'giu') : null;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length;) {
      const line = lines[i];
      const marker = line.match(fence), title = line.match(heading), bullet = line.match(listItem);
      if (!line.trim()) { i++; continue; }
      if (marker) {
        const closing = new RegExp('^\\s{0,3}' + marker[1][0] + '{' + marker[1].length + ',}\\s*$');
        const start = ++i;
        while (i < lines.length && !closing.test(lines[i])) i++;
        const content = lines.slice(start, i).join('\n');
        if (i < lines.length) i++;
        const block = node('div', 'dialogue-code');
        const bar = node('div', 'dialogue-code-bar');
        bar.append(node('span', '', marker[2] || '代码'), copyButton('复制代码', content));
        const pre = node('pre'), code = node('code');
        appendMarked(code, content, highlighter);
        pre.append(code); block.append(bar, pre); body.append(block);
      } else if (title) {
        const element = node(title[1].length < 3 ? 'h3' : 'h4');
        inline(element, title[2], highlighter); body.append(element); i++;
      } else if (bullet) {
        const ordered = /\d/.test(bullet[1][0]);
        const list = node(ordered ? 'ol' : 'ul');
        if (ordered) list.start = Number.parseInt(bullet[1], 10);
        while (i < lines.length) {
          const item = lines[i].match(listItem);
          if (!item || /\d/.test(item[1][0]) !== ordered) break;
          const itemNode = node('li'); inline(itemNode, item[2], highlighter); list.append(itemNode); i++;
        }
        body.append(list);
      } else if (quote.test(line)) {
        const block = node('blockquote'), content = [];
        while (i < lines.length && quote.test(lines[i])) content.push(lines[i++].match(quote)[1]);
        inline(block, content.join('\n'), highlighter); body.append(block);
      } else {
        const start = i++;
        while (i < lines.length && lines[i].trim() && !fence.test(lines[i]) &&
          !heading.test(lines[i]) && !listItem.test(lines[i]) && !quote.test(lines[i])) i++;
        const paragraph = node('p');
        inline(paragraph, lines.slice(start, i).join('\n'), highlighter); body.append(paragraph);
      }
    }
    return body;
  }

  function renderMessage(message, term) {
    const own = message.role === 'user';
    const block = node('article', 'dialogue-message' + (own ? ' dialogue-own' : ''));
    const top = node('div', 'dialogue-message-meta');
    top.append(node('strong', '', own ? '你' : 'Harness'));
    if (validTime(message.time)) {
      const time = node('time', '', clock.format(message.time));
      time.dateTime = new Date(message.time).toISOString();
      time.title = fullDate.format(message.time) + ' ' + clock.format(message.time);
      top.append(time);
    }
    top.append(copyButton('复制消息', message.text));
    block.append(top, messageBody(message.text, term));
    return block;
  }

  function renderThread(before, shouldFollow) {
    const { rows, term, rounds } = conversation;
    const height = thread.scrollHeight, top = thread.scrollTop;
    let previousDay = '';
    const content = [];
    for (const row of rows) {
      if (validTime(row.time)) {
        const day = fullDate.format(row.time);
        if (day !== previousDay) content.push(node('p', 'dialogue-day', day));
        previousDay = day;
      }
      content.push(renderMessage(row, term));
    }
    messages.replaceChildren(...content);
    const shownRounds = term
      ? rounds.filter((round) => folded(round.user + '\n' + round.assistant).includes(folded(term)))
      : rounds;
    const signature = JSON.stringify([term, shownRounds]);
    if (signature !== continuationKey) {
      continuationKey = signature;
      continuation.replaceChildren(...shownRounds.flatMap((round) => [
        renderMessage({ role: 'user', text: round.user, time: round.at }, term),
        renderMessage({ role: 'assistant', text: round.assistant, time: round.at }, term),
      ]));
    }
    find('dialogue-continuation').hidden = !shownRounds.length;
    empty.hidden = content.length > 0 || shownRounds.length > 0;
    empty.textContent = term ? '没有找到匹配的消息。' : '这段会话还没有可显示的文字。';
    updateReader();
    if (before) thread.scrollTop = top + thread.scrollHeight - height;
    else if (shouldFollow) thread.scrollTop = thread.scrollHeight;
    else thread.scrollTop = top;
    find('dialogue-latest').hidden = nearEnd();
  }

  async function loadThread(earlier = false) {
    const current = conversation;
    if (!current || messageRequest || (earlier && (!current.more || !current.rows.length))) return;
    const task = new AbortController();
    messageRequest = task;
    const requestTerm = current.term;
    const params = new URLSearchParams();
    if (requestTerm) params.set('q', requestTerm);
    if (earlier) params.set('before', String(current.rows[0].seq));
    older.disabled = true;
    try {
      const page = await api('/api/dialogues/' + encodeURIComponent(current.id) + '?' + params, undefined,
        AbortSignal.any([task.signal, AbortSignal.timeout(17_000)]));
      if (conversation !== current || current.term !== requestTerm) return;
      const shouldFollow = !current.loaded || nearEnd();
      current.details = page.session;
      const item = sessions.find((session) => session.id === current.id);
      if (item && page.session) Object.assign(item, page.session);
      if (current.term) {
        const matches = (page.continuation || current.rounds).reduce((total, round) =>
          total + [round.user, round.assistant].filter(text => folded(text).includes(folded(current.term))).length, 0);
        current.matches = (page.matchingCount || 0) + matches;
      }
      const rows = [...new Map([...current.rows, ...page.messages].map(row => [row.seq, row])).values()].sort((a,b) => a.seq - b.seq);
      const rounds = page.continuation ?? current.rounds;
      const changed = !current.loaded || rows.length !== current.rows.length ||
        rows[0]?.seq !== current.rows[0]?.seq || rows.at(-1)?.seq !== current.rows.at(-1)?.seq ||
        JSON.stringify(rounds) !== JSON.stringify(current.rounds);
      if (earlier || !current.loaded) current.more = page.hasMore;
      current.rows = rows; current.rounds = rounds; current.loaded = true;
      if (changed) renderThread(earlier, shouldFollow);
      else updateReader();
      renderCatalog();
    } catch (error) {
      if (!task.signal.aborted && conversation === current) {
        feedback.textContent = error.message;
        if (!current.loaded) { empty.hidden = false; empty.textContent = '消息读取失败。'; }
      }
    } finally {
      if (messageRequest === task) {
        messageRequest = undefined;
        older.disabled = false;
      }
    }
  }

  function clearThread(keepSearch = false) {
    messageRequest?.abort();
    messageRequest = undefined;
    messages.replaceChildren(); continuation.replaceChildren(); continuationKey = '';
    find('dialogue-continuation').hidden = true;
    if (!keepSearch) searchInput.value = '';
    feedback.textContent = '';
    thread.scrollTop = 0;
    empty.hidden = false;
    empty.textContent = conversation ? '正在读取消息…' : '此项目暂无已保存的 Harness 会话。';
    updateReader();
  }

  function selectConversation(id, closeCatalog = false) {
    if (conversation?.id === id) return;
    conversation = id ? { id, term: '', rows: [], rounds: [], loaded: false, more: false, searchOpen: false } : undefined;
    input.value = '';
    clearThread();
    renderCatalog();
    if (closeCatalog && window.matchMedia('(max-width: 680px)').matches) find('dialogue-sidebar').open = false;
    if (id) void loadThread();
  }

  async function refresh() {
    if (catalogBusy || document.hidden || !root.getClientRects().length) return;
    catalogBusy = true;
    try {
      const data = await api('/api/dialogues');
      maySend = Boolean(data.sendEnabled);
      const previous = new Map(sessions.map(session => [session.id, session]));
      sessions = data.sessions.map(session => ({...previous.get(session.id), ...session}));
      if (!sessions.length) empty.textContent = '此项目暂无已保存的 Harness 会话。';
      if (!sessions.some(session => session.id === conversation?.id)) {
        selectConversation((sessions.find(session => session.title) || sessions[0])?.id);
      }
      else void loadThread();
      renderCatalog(); updateReader();
    } catch (error) { feedback.textContent = error.message; }
    finally { catalogBusy = false; }
  }

  filter.addEventListener('input', renderCatalog);
  find('dialogue-refresh').addEventListener('click', () => {
    feedback.textContent = '';
    void refresh();
  });
  find('dialogue-find').addEventListener('click', () => {
    if (!conversation) return;
    conversation.searchOpen = !conversation.searchOpen;
    if (!conversation.searchOpen && conversation.term) applySearch('');
    else updateReader();
    if (conversation.searchOpen) searchInput.focus();
  });
  function applySearch(term) {
    if (!conversation || conversation.term === term) return;
    conversation = {...conversation, term, rows: [], rounds: [], loaded: false, more: false, matches: undefined};
    searchInput.value = term;
    clearThread(true);
    void loadThread();
  }
  searchForm.addEventListener('submit', (event) => {
    event.preventDefault(); applySearch(searchInput.value.trim());
  });
  find('dialogue-clear-search').addEventListener('click', () => { searchInput.value = ''; applySearch(''); searchInput.focus(); });
  older.addEventListener('click', () => void loadThread(true));
  thread.addEventListener('scroll', () => { find('dialogue-latest').hidden = nearEnd(); }, { passive: true });
  find('dialogue-latest').addEventListener('click', () => { thread.scrollTop = thread.scrollHeight; });
  window.addEventListener('account-tab-change', () => void refresh());
  composer.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = input.value.trim(), id = conversation?.id;
    if (sending || !text || !id || composer.hidden) return;
    sending = true; updateReader();
    feedback.textContent = '正在等待 Harness 回复…';
    try {
      await api('/api/dialogues/' + encodeURIComponent(id), {text});
      if (conversation?.id === id && input.value.trim() === text) input.value = '';
      if (conversation?.id === id) feedback.textContent = '已发送。';
    } catch (error) { if (conversation?.id === id) feedback.textContent = error.message; }
    finally { sending = false; updateReader(); void refresh(); }
  });
  void refresh();
  setInterval(refresh, 10_000);
})();
`
