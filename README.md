# DeepSeek Space — 基于 DeepSeek Harness 的跨平台“活人”AI伴侣

`deepseek-space` 以 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（Cordis 插件微内核 + 完整工具执行环）为基座，融合 **AIFriend** 的“活人感”生活/记忆/节奏引擎与 **AstrBot** 的统一多平台 `UMO` 路由思想，打造一个能够**在现实时间线中自主生活、刷 B站/抖音/QQ空间，并自主决定在不同平台给主人发不同消息**的个人 AI 伴侣。

---

## 核心特性

1. **DeepSeek Harness 原生插件底座（可用性优先）**
   - 通过 `src/dsh-plugin/index.ts` 与 `cordis.patch.yml` 原生挂载到 `dsh`（支持 `dsh web` 与 `dsh --profile sdk`）。
   - 同时支持 **24/7 Daemon 模式**（通过 `@deepseek-ai/dsh-sdk-client` 驱动持久化会话）和 **Web UI 模式**（直接在 DeepSeek Harness Web 界面对话并触发所有社交工具）。
2. **多平台像真人一样漫游与互动（无群聊、无桌面形象）**
   - **QQ / QQ空间**：通过 OneBot v11（NapCat / Lagrange / LLOneBot）收发一对一私聊（严格过滤群聊），支持多条分片、模拟打字延迟；可选 QQ 官方 Bot v2 与 QQ空间浏览器刷动态/发说说。
   - **B站（Bilibili）**：混合 Web API + 持久化 Chrome Cookie，支持刷热门/首页推荐/关注动态、搜索视频、查看视频详情与热评、点赞、投币、收藏、发评论、发公开动态与给主人发 B站私信。
   - **抖音（Douyin）**：基于真实 Chrome 持久化 Profile（`playwright-core`），支持刷推荐流、搜短视频、读文案与热评、点赞/收藏/评论以及发抖音私信。遇到登录墙或人机验证会如实提示，不绕过验证码。
3. **跨平台统一人格与差异化表达**
   - 全局只维护同一个“灵魂”与 SQLite 状态库（生活作息、心情/精力、长期记忆、待兑现约定、已浏览内容），但通过 `platformEtiquette` 区分每个平台的表达风格：
     - **QQ**：高频日常碎碎念、短句气泡、QQ空间心情说说
     - **B站**：聊长视频/UP主/审美感悟、发公开日常动态
     - **抖音**：把刷到的搞笑/萌宠/探店短视频直接私信推给主人并附带吐槽

---

## 快速开始

### 1. 安装依赖与构建

需要 Node.js `>= 24`（已验证 `v24.22.3`）以及本机 Chrome（默认 `/usr/bin/google-chrome`）：

```bash
npm install
npm run build
npm test
```

### 2. 配置环境变量与配置文件

```bash
cp .env.example .env
cp config.example.yaml config.yaml
cp persona.example.yaml persona.yaml
```

编辑 `.env` 与 `config.yaml`：
- 填入 `DEEPSEEK_API_KEY`
- 配置 QQ OneBot v11（例如 NapCat 暴露的 `ws://127.0.0.1:3001` 与 `http://127.0.0.1:3000`）以及主人 QQ 号 `QQ_OWNER_ID`
- 填入主人在 B站的 UID（`BILIBILI_OWNER_UID`）和抖音昵称（`DOUYIN_OWNER_NAME`）

### 3. 扫码登录 B站 / 抖音 / QQ空间

运行以下命令会打开真实 Chrome 窗口，你只需扫码一次，登录态会保存在 `data/browser-profiles/` 中长期复用：

```bash
npm run login -- bilibili
npm run login -- douyin
npm run login -- qq
```

### 4. 运行自检

```bash
npm run doctor
```

### 5. 启动方式

* **方式 A：24/7 伴侣守护进程（推荐日常使用）**
  自动监听 QQ 私聊、按真人打字节奏分条回复，并每隔一段时间自主唤醒去逛 B站/抖音/QQ空间、更新心情、兑现约定或主动找主人聊天：
  ```bash
  npm run daemon
  ```

* **方式 B：DeepSeek Harness 官方 Web UI 模式**
  在浏览器中直接体验集成了活人伴侣插件的完整 DeepSeek Harness：
  ```bash
  npm run web
  ```

* **单次测试某平台漫游**：
  ```bash
  npm run roam -- bilibili
  npm run roam -- douyin
  ```
