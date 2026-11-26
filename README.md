# DeepSeek-Space — 基于 DeepSeek Harness 的跨平台“活人”AI伴侣

`deepseek-space` 以 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（Cordis 插件微内核 + 完整工具执行环）为基座，融合 **AIFriend** 的“活人感”生活/记忆/节奏引擎与 **AstrBot** 的统一多平台 `UMO` 路由思想，打造一个能够**在现实时间线中自主生活、刷 B站/抖音/QQ空间，并自主决定在不同平台给主人发不同消息**的个人 AI 伴侣。

---

## 核心特性

1. **System 1（Laya / Jev）+ System 2（DeepSeek Harness）双脑架构**
   - **本地 System 1（~33ms 零幻觉判断）**：内置本地 **Laya**（兼容 `POST /v1/systemone`）与 **Jev** 接口及启发式自动兜底。后台每轮心跳零 Token 演化五维内驱力（无聊度、孤独度、小情绪/委屈、分享欲、精力），由 Laya 决定是否真正唤醒大模型、决定此刻冲动类型（刷B站、刷抖音、自己发生一件连贯的身边小事、写个人日记、发动态或联系主人），并**动态编辑内心状态提示词注入上下文**。
   - **会话与长期记忆**：私聊按会话取回相关的 SQLite 记忆，支持项目别名、中文两字关键词和近似拼写。同一话题的短追问可沿用最近的对话，最多连续四轮。换话题或超过 30 分钟会新开对话。需要接上其他平台时，在消息里说清来源，例如「接着聊昨天在 B站说的月港」。
   - **原生复用 DSH 时间上下文**：直接依赖 DeepSeek Harness 内置 `@deepseek-ai/dsh-time-context` 感知时间，不在人格提示词中重复硬编码时间。
   - **Observe Mode（观察模式）**：可在 `config.yaml` 设置 `outbox.observeMode: true`，先只记录计划发送的消息与动态而不真发到外部平台，方便前期审计调性。
2. **多平台像真人一样漫游与互动（无群聊、无桌面形象）**
   - **QQ / QQ空间**：通过 OneBot v11（NapCat / Lagrange / LLOneBot）收发一对一私聊（严格过滤群聊），支持多条分片、随情绪变化的打字节奏；可选 QQ 官方 Bot v2 与 QQ空间浏览器刷动态/发说说。
   - **B站（Bilibili）**：混合 Web API（含 **WBI 签名**）+ 持久化 Chrome Cookie，支持刷热门/首页推荐/关注动态、搜索视频、**读取视频字幕原文与热评**（借鉴 `dsh-bili-scroll`）、点赞、投币、收藏、发评论、发公开动态与给主人发 B站私信。
   - **防风控与去AI八股护栏**：吸收社区“养鱼/大肥鱼”踩坑经验——心跳采用 `±30%` 随机抖动间隔、每日公开评论/发帖/点赞硬上限（`outbox.dailyLimits`）、连续空醒自动退避（`consecutiveIdleWakes`）、未获回复后主动降频、漫游 Worker 每 20 轮自动换房防止上下文膨胀，以及禁用“哈哈确实/这让我想到”等 AI 八股提示词约束。
   - **抖音（Douyin）**：基于真实 Chrome 持久化 Profile（`playwright-core`），支持刷推荐流、搜短视频、读文案与热评、点赞/收藏/评论以及发抖音私信。遇到登录墙或人机验证会如实提示，不绕过验证码。
3. **跨平台统一人格与差异化表达**
   - 全局只维护同一个“灵魂”与 SQLite 状态库（内驱力、心情/精力、长期记忆、待兑现约定、已浏览内容），通过 `platformEtiquette` 区分每个平台的表达风格。

---

### 可选：启动本地 Laya System-1 服务

如果你本机已部署 Laya（默认监听 `http://127.0.0.1:8000`）：

```bash
pip install "laya[serve]"
laya-serve
```

未启动 Laya 时，`deepseek-space` 会按 `system1.fallbackToHeuristic: true` 自动使用内置五维内驱力启发式判断，仍可正常开箱运行。

私聊生成时，Laya 通过同一个 `/v1/systemone` 接口并行选择回复节奏。首段等待扣除排队和生成所耗的时间，`rhythm.firstReplyMaxMs` 和分段间隔都有上限。节奏判断离线、超时或无有效结果时自动采用本地节奏。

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
- QQ OneBot 可在 `stickers` 中登记表情包，例如 `smile: "./assets/smile.gif"`。素材可用相对配置文件的本地图片，或你已授权的 HTTPS 图片地址。素材不可用或渠道不支持时会发正文。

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
