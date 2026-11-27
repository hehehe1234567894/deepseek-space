import { dialogueClient } from './dialogue-client.js'
import { accountTerminalCommands } from './terminal-commands.js'

export function renderDialoguePage(nonce: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>对话 · DeepSeek Space</title>
<style nonce="${nonce}">
body{margin:0;background:#f2f5f9;color:#17233b;font:16px/1.55 system-ui,sans-serif}main{max-width:1180px;margin:auto;padding:28px 16px}a{color:#214fae}
</style>
<main><a href="/#accounts">返回面板</a>${renderDialogueSection(nonce)}</main>
</html>`
}

export function renderDialogueSection(nonce: string): string {
  const { accounts } = accountTerminalCommands()
  return `
<style nonce="${nonce}">
#harness-dialogues{--dialogue-ink:#17233b;--dialogue-sub:#4e5d76;--dialogue-line:#e0e6ef;--dialogue-accent:#315bb8;box-sizing:border-box;margin:0;padding:0;background:#fff;color:var(--dialogue-ink);border:1px solid var(--dialogue-line);border-radius:16px;overflow:hidden;box-shadow:0 14px 38px -29px #1b356a77}
#harness-dialogues *{box-sizing:border-box}
#harness-dialogues [hidden]{display:none!important}
#harness-dialogues .dialogue-top{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:17px 22px;border-bottom:1px solid var(--dialogue-line);background:#fff}
#harness-dialogues .dialogue-top h2{font-size:1.18rem;line-height:1.3;margin:0;font-weight:710;letter-spacing:.01em}
#harness-dialogues .dialogue-top-actions,#harness-dialogues .dialogue-reader-actions,#harness-dialogues .dialogue-search-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
#harness-dialogues #dialogue-mode{font-size:.79rem;white-space:nowrap;color:#345277;background:#edf3fa;border:1px solid #dce7f5;padding:3px 9px;border-radius:999px}
#harness-dialogues .dialogue-layout{display:grid;grid-template-columns:minmax(208px,28%) minmax(0,1fr);min-height:0}
#harness-dialogues .dialogue-sidebar{min-width:0;background:#f7f9fc;border-right:1px solid var(--dialogue-line);padding:14px 0 10px}
#harness-dialogues .dialogue-sidebar summary{display:flex;align-items:center;justify-content:space-between;list-style:none;padding:1px 16px 10px;cursor:pointer;color:var(--dialogue-sub);font-size:.84rem;font-weight:670}
#harness-dialogues .dialogue-sidebar summary::-webkit-details-marker{display:none}
#harness-dialogues .dialogue-sidebar summary>span{font-variant-numeric:tabular-nums;color:#587094;font-size:.78rem}
#harness-dialogues .dialogue-sidebar summary:focus-visible,#harness-dialogues button:focus-visible{outline:2px solid #527cdf;outline-offset:-2px}
#harness-dialogues input,#harness-dialogues textarea{margin:0;background:#fff;color:var(--dialogue-ink);padding:8px 10px;border:1px solid #cfd9e8;border-radius:8px;font:inherit;font-size:.9rem}
#harness-dialogues input:focus,#harness-dialogues textarea:focus{outline:2px solid #bed0f3;outline-offset:1px;border-color:#718fc8}
#harness-dialogues #session-filter{display:block;width:calc(100% - 28px);margin:0 14px 11px}
#harness-dialogues #dialogue-sessions{max-height:min(57vh,520px);overflow:auto;overscroll-behavior:contain;display:grid;gap:3px;padding:0 8px}
#harness-dialogues .dialogue-session{padding:10px 9px 10px 11px;text-align:left;color:#263d5e;background:transparent;border:1px solid transparent;border-radius:9px;min-width:0;width:100%}
#harness-dialogues .dialogue-session:hover{background:#edf2fa}
#harness-dialogues .dialogue-session[aria-pressed=true]{background:#e8f0fc;border-color:#cdddf4;box-shadow:inset 3px 0 0 #5379c7;color:#172d57}
#harness-dialogues .dialogue-session-heading{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
#harness-dialogues .dialogue-session-heading strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.87rem;font-weight:680}
#harness-dialogues .dialogue-session-heading time{white-space:nowrap;color:#516582;font-size:.74rem}
#harness-dialogues .dialogue-session-preview{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:5px;color:var(--dialogue-sub);font-size:.77rem}
#harness-dialogues .dialogue-catalog-empty{padding:1px 9px;margin:4px 0}
#harness-dialogues .dialogue-reader{display:flex;flex-direction:column;min-width:0;background:#fff}
#harness-dialogues .dialogue-reader-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:15px 19px;border-bottom:1px solid #edf0f6}
#harness-dialogues .dialogue-reader-title{min-width:0}
#harness-dialogues #reader-title{font-size:1.02rem;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#harness-dialogues #reader-meta{margin:2px 0 0;color:var(--dialogue-sub);font-size:.8rem}
#harness-dialogues #reader-meta:empty{display:none}
#harness-dialogues button{cursor:pointer;font-family:inherit}
#harness-dialogues .dialogue-quiet{color:#315086;background:#fff;border:1px solid #d7e0ed;border-radius:8px;padding:5px 9px;font-size:.8rem;line-height:1.55;white-space:nowrap}
#harness-dialogues .dialogue-quiet:hover{background:#f0f4fb;border-color:#b9c9e3}
#harness-dialogues button:disabled{cursor:default;opacity:.56}
#harness-dialogues #dialogue-search{display:flex;align-items:center;gap:8px;padding:9px 16px;background:#f9fbfe;border-bottom:1px solid var(--dialogue-line)}
#harness-dialogues #dialogue-query{flex:1;min-width:88px}
#harness-dialogues #dialogue-scroll{height:clamp(360px,59vh,710px);overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding:12px clamp(12px,2.5vw,27px) 23px;background:#fff}
#harness-dialogues .dialogue-older-row{text-align:center;margin:0 0 13px}
#harness-dialogues .dialogue-day{text-align:center;font-size:.75rem;color:#5d6c86;padding:2px 8px;margin:14px 0}
#harness-dialogues .dialogue-message{min-width:0;max-width:100%;padding:2px 0 8px;margin:16px 0}
#harness-dialogues .dialogue-own{width:fit-content;max-width:90%;margin-left:auto;padding:10px 13px;background:#eef4ff;border:1px solid #dbe6fa;border-radius:12px}
#harness-dialogues .dialogue-message-meta{display:flex;gap:8px;align-items:center;margin-bottom:5px;color:#596b87;font-size:.77rem}
#harness-dialogues .dialogue-message-meta strong{color:#284369;font-size:.84rem}
#harness-dialogues .dialogue-message-meta time{font-variant-numeric:tabular-nums;white-space:nowrap}
#harness-dialogues .dialogue-message-meta button{margin-left:auto;font-size:.72rem;padding:2px 6px;background:transparent}
#harness-dialogues .dialogue-body{font-size:.93rem;line-height:1.72;overflow-wrap:anywhere}
#harness-dialogues .dialogue-body p,#harness-dialogues .dialogue-body blockquote{white-space:pre-wrap;color:inherit;margin:0 0 10px}
#harness-dialogues .dialogue-body>*:last-child{margin-bottom:0}
#harness-dialogues .dialogue-body h3,#harness-dialogues .dialogue-body h4{font-size:1em;margin:10px 0 5px;color:var(--dialogue-ink)}
#harness-dialogues .dialogue-body ol,#harness-dialogues .dialogue-body ul{padding-inline-start:22px;margin:0 0 10px}
#harness-dialogues .dialogue-body blockquote{padding-left:11px;border-left:3px solid #bbcae1;color:#475c7a}
#harness-dialogues .dialogue-body a{color:#234ea9;text-decoration:underline;text-underline-offset:2px}
#harness-dialogues .dialogue-body mark{color:#432905;background:#ffe8a5;border-radius:2px;padding:0 1px}
#harness-dialogues .dialogue-code{background:#142039;color:#eef4ff;border-radius:9px;overflow:hidden;margin:9px 0 12px}
#harness-dialogues .dialogue-code-bar{display:flex;justify-content:space-between;align-items:center;padding:6px 10px;border-bottom:1px solid #314261;font-size:.74rem;color:#c5d0e6}
#harness-dialogues .dialogue-code-bar button{background:#263653;color:#eef4ff;border-color:#465775;font-size:.71rem;padding:3px 7px}
#harness-dialogues .dialogue-code pre{margin:0;padding:11px 12px;overflow:auto;white-space:pre;font: .82rem/1.62 ui-monospace,SFMono-Regular,Consolas,monospace}
#harness-dialogues .dialogue-code code{background:none;padding:0;color:inherit;overflow-wrap:normal}
#harness-dialogues .dialogue-continuation{margin-top:16px;padding-top:10px;border-top:1px solid var(--dialogue-line)}
#harness-dialogues .dialogue-continuation h3{font-size:.85rem;margin:4px 0;color:#536989}
#harness-dialogues .dialogue-muted{font-size:.84rem;color:var(--dialogue-sub)}
#harness-dialogues #dialogue-empty{padding:48px 8px;text-align:center;color:var(--dialogue-sub);font-size:.91rem}
#harness-dialogues .dialogue-footer{padding:7px 16px 10px;min-height:37px;border-top:1px solid #edf0f6;display:flex;gap:8px;align-items:center;justify-content:space-between;background:#fafbfd}
#harness-dialogues #feedback:not(:empty){color:#455e84;font-size:.8rem;margin:0}
#harness-dialogues #feedback:empty{display:none}
#harness-dialogues #dialogue-access-hint{color:#526988;font-size:.79rem;margin:0;overflow-wrap:anywhere}
#harness-dialogues #dialogue-latest{margin-inline-start:auto}
#harness-dialogues #composer{padding:10px 16px;display:grid;gap:6px;border-top:1px solid var(--dialogue-line)}
#harness-dialogues #composer textarea{width:100%;min-height:70px;resize:vertical}
#harness-dialogues #composer button{justify-self:end}
@media(max-width:680px){
  #harness-dialogues .dialogue-top{padding:13px}
  #harness-dialogues .dialogue-top h2{font-size:1.03rem}
  #harness-dialogues .dialogue-layout{grid-template-columns:minmax(0,1fr)}
  #harness-dialogues .dialogue-sidebar{padding:10px 0 7px;border-right:0;border-bottom:1px solid var(--dialogue-line)}
  #harness-dialogues .dialogue-sidebar summary{padding-bottom:4px}
  #harness-dialogues .dialogue-sidebar summary::after{content:'+';font-size:.9rem;margin-left:6px}
  #harness-dialogues .dialogue-sidebar[open] summary::after{content:'−'}
  #harness-dialogues .dialogue-sidebar summary>span{margin-left:auto}
  #harness-dialogues #session-filter{margin-top:6px}
  #harness-dialogues #dialogue-sessions{max-height:152px}
  #harness-dialogues .dialogue-reader-bar{padding:12px;align-items:flex-start}
  #harness-dialogues #dialogue-scroll{height:clamp(320px,57vh,550px)}
  #harness-dialogues .dialogue-own{max-width:95%}
  #harness-dialogues #dialogue-search{padding:8px 10px}
}
</style>
<section id="harness-dialogues" aria-labelledby="harness-dialogue-title">
<header class="dialogue-top">
  <h2 id="harness-dialogue-title">Harness 对话</h2>
  <div class="dialogue-top-actions"><span id="dialogue-mode">只读</span><button id="dialogue-refresh" class="dialogue-quiet" type="button">刷新</button></div>
</header>
<div class="dialogue-layout">
  <details id="dialogue-sidebar" class="dialogue-sidebar" open>
    <summary>会话 <span id="session-count" aria-label="会话数"></span></summary>
    <input id="session-filter" type="search" maxlength="120" aria-label="搜索会话" placeholder="搜索会话">
    <div id="dialogue-sessions"><p class="dialogue-muted dialogue-catalog-empty">正在读取会话…</p></div>
  </details>
  <div class="dialogue-reader">
    <header class="dialogue-reader-bar">
      <div class="dialogue-reader-title"><h3 id="reader-title">对话</h3><p id="reader-meta"></p></div>
      <div class="dialogue-reader-actions"><button id="dialogue-find" class="dialogue-quiet" type="button" disabled>查找消息</button></div>
    </header>
    <form id="dialogue-search" hidden>
      <input id="dialogue-query" type="search" maxlength="120" placeholder="查找这段会话中的文字" aria-label="查找消息">
      <div class="dialogue-search-actions"><button class="dialogue-quiet" type="submit">查找</button><button id="dialogue-clear-search" class="dialogue-quiet" type="button">清除</button></div>
    </form>
    <div id="dialogue-scroll" tabindex="0" aria-label="对话消息">
      <div class="dialogue-older-row"><button id="older" class="dialogue-quiet" type="button" hidden>加载更早消息</button></div>
      <p id="dialogue-empty">正在读取会话…</p>
      <div id="messages"></div>
      <div id="dialogue-continuation" class="dialogue-continuation" hidden><h3>面板续聊</h3><div id="continuation"></div></div>
    </div>
    <form id="composer" method="post" hidden>
      <textarea id="text" aria-label="续聊消息" placeholder="输入续聊消息" maxlength="4000" required></textarea><button type="submit">发送</button>
    </form>
    <footer class="dialogue-footer">
      <div><div id="feedback" role="status"></div><p id="dialogue-access-hint">终端开启文字续聊 <code>${accounts} dialogues on</code></p></div>
      <button id="dialogue-latest" class="dialogue-quiet" type="button" hidden>回到最新</button>
    </footer>
  </div>
</div>
</section>
<script nonce="${nonce}">${dialogueClient}</script>
`
}
