# DeepSeek-Space — 基于 DeepSeek Harness 的跨平台“活人”AI伴侣

`deepseek-space` 以 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（Cordis 插件微内核 + 完整工具执行环）为基座，融合 **AIFriend** 的“活人感”生活/记忆/节奏引擎与 **AstrBot** 的统一多平台 `UMO` 路由思想，打造一个能够**在现实时间线中自主生活、刷 B站/抖音/QQ空间，并自主决定在不同平台给主人发不同消息**的个人 AI 伴侣。

## 快速部署（Linux）

### Docker Compose

在仓库目录运行一条命令，启动账号面板和伴侣：

```bash
docker compose up -d --build
```

面板默认访问 `http://127.0.0.1:3790`，用户名为 `accounts`。在可信的本机终端用 `docker compose exec panel cat /state/.accounts/config.yaml/panel-token` 读取密码。已有面板占用端口时，用 `DSH_SPACE_ACCOUNTS_PORT=3791 docker compose up -d --build` 更换端口。Compose 使用 Linux 主机网络，因此容器可访问本机 Laya 和 OneBot，面板仍监听回环地址。

配置和授权保存在 Compose 的 `state` 卷中。用 `docker compose exec panel nano /state/.env` 填入 DeepSeek API Key、`docker compose exec panel nano /state/config.yaml` 修改运行配置，然后运行 `docker compose restart companion`。用 `docker compose logs -f panel companion` 查看日志。

### Linux 原生安装包

在联网的 Linux x64 或 arm64 构建机上，用 Node.js 24、项目开发依赖和 C/C++ 构建工具执行 `sh deploy/build-native.sh`。安装程序和 SHA-256 文件输出到 `dist/native/`，可用 `sha256sum -c deepseek-space-linux-x64.sha256` 核对。构建机按自身架构打包。目标 Linux 需有兼容的 glibc 和系统基础命令，已验证 Ubuntu 24.04 x64。

将对应安装程序复制到目标机。以 x64 为例，一条命令完成安装并启动账号面板：

```bash
chmod +x deepseek-space-linux-x64 && ./deepseek-space-linux-x64
```

安装包附带 Node.js、Harness 和 SQLite 运行依赖。使用 `--port 3791` 可改端口，`--install-only` 可只安装。默认命令装在 `~/.local/bin/deepseek-space`，配置、面板密码和会话保存在 `~/.local/share/deepseek-space/state`。填入该目录的 `.env` 后运行 `~/.local/bin/deepseek-space daemon` 启动伴侣。B 站和抖音的浏览器功能还需要系统 Chrome 或 Chromium，可在 `.env` 中设置 `CHROME_EXECUTABLE_PATH` 指定路径。

两种方式的全新安装都默认启用试运行，关闭主动唤醒和面板发送。重新安装或重建镜像时会复用现有配置、数据库和账号授权。

### Windows 原生运行

在 Windows x64 上双击 `deepseek-space-windows-x64-online.exe`，程序会安装到当前用户的 `%LOCALAPPDATA%\DeepSeekSpace` 并打开账号面板。安装包自带 Windows Node.js，首次启动联网安装锁定的运行依赖。用 `--port 3791` 改面板端口，`--install-only` 只安装，`--setup` 重新选择 Harness。

在装好 Node.js 24、项目开发依赖和 PowerShell 7 的构建机上，运行 `pwsh -NoProfile -File deploy/build-windows-online.ps1` 可生成联网 EXE。需要预装所有运行依赖的离线包时，在 Windows x64 构建机上运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\deploy\build-windows.ps1
```

离线构建产物为 `dist/native/deepseek-space-windows-x64.exe` 和同名 ZIP。ZIP 解压后运行其中的 `.\deepseek-space.cmd`。直接从仓库安装时，先装 Windows x64 Node.js 24，再运行 `.\deepseek-space.cmd setup`。某些原生依赖缺少预构建文件时，准备依赖的机器还需 Python 和 Visual Studio C++ 工具。

安装时选择「复用已有 Harness」或「独立 Harness」。复用模式接受兼容的 `@deepseek-ai/dsh` npm 安装目录或其 `package.json`，能自动发现全局 npm 安装。独立模式使用 DeepSeek Space 随包准备的 Harness。两种模式都使用 `%LOCALAPPDATA%\DeepSeekSpace\state` 内的独立配置、账号、浏览器资料、SQLite 和 Harness 会话。选项可用 `.\deepseek-space.cmd setup` 重选，既有状态会保留。

面板默认是 `http://127.0.0.1:3790`。填写状态目录下 `.env` 的 API Key 后，在安装目录运行 `.\deepseek-space.cmd daemon` 启动伴侣。用 `.\deepseek-space.cmd background start 3791` 让两个进程在当前用户登录后后台启动，日志写入状态目录的 `logs`。用 `.\deepseek-space.cmd background status` 查看状态、`.\deepseek-space.cmd background stop` 停止当前运行、`.\deepseek-space.cmd background remove` 移除自启任务。

Windows 的 QQ 授权码命令为 `.\deepseek-space.cmd accounts qq-panel-code`。NapCat 可以和伴侣都跑在 Windows 本机，通过 OneBot 的本机地址连接。Windows 本机面板使用回环监听；已有 Ubuntu EasyTier 面板可继续从 Windows 浏览器访问。

### Windows（WSL 2）

Windows 可以在 WSL 2 的 Ubuntu 中运行 Linux 安装包。尚未安装 Ubuntu 时，在管理员 PowerShell 运行 `wsl --install -d Ubuntu-24.04`，按提示重启，并用 `wsl -l -v` 确认该分发版使用版本 2。把对应架构的安装包复制到 Ubuntu 主目录，在 Ubuntu 终端执行上面的安装命令。用 Windows 浏览器打开 `http://localhost:3790` 或指定端口即可。扫码和漫游需要浏览器时，在 Ubuntu 中安装 Chrome 或 Chromium。已经部署在另一台 Ubuntu 机器上的用户，可以直接从 Windows 浏览器访问其 EasyTier 面板。

Linux x64 安装包也可在对应架构的 WSL 中使用。NapCat 可以运行在 Windows 宿主机，再通过反向 WebSocket 连接 WSL 中的伴侣。若配置 Windows 到 WSL 的本机转发，用 Windows 侧的 `127.0.0.1` 和伴侣设置的反向端口；实际连接取决于 WSL 网络设置。详见 [微软 WSL 安装说明](https://learn.microsoft.com/windows/wsl/install)和 [WSL 网络说明](https://learn.microsoft.com/windows/wsl/networking)。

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

私聊生成时，Laya 通过同一个 `/v1/systemone` 接口并行选择回复节奏。首段等待扣除消息聚合和生成所耗的时间，`rhythm.firstReplyMaxMs` 和分段间隔都有上限。节奏判断离线、超时或无有效结果时自动采用本地节奏。

私聊仅接受在 `owner.channels` 中绑定的主人。可以直接说「接着聊昨天在 B站说的月港」，或用「把咖啡偏好改成只喝热的」「忘掉这个偏好」更正或撤回记忆。

回复进度保存在 SQLite。明确拒绝的消息段会有限重试，进程重启可继续发送尚未开始的段。无法判断是否已收到的消息会保留为待确认状态。日志分别记录聚合、排队、视觉识别、生成、节奏等待与平台请求的耗时。连发聚合默认 650 毫秒，可用 `rhythm.inboundDebounceMs` 覆盖。

控制台里的「回复进度」显示已确认的段数和下次重试时间。可筛选「待核对」，在平台确认后将异常条目标为「已核对」。标记仅更新核对记录。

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
- QQ OneBot 可在 `stickers` 中登记表情包，例如 `smile: { source: "./assets/smile.gif", label: "开心点头" }`。旧的字符串路径仍可用。素材可以是本地图片或已授权的 HTTPS 图片，在面板的表情包库可编辑文字标注。收到 QQ 表情时使用平台已有的描述，收到匹配表情包库的图片时使用登记标注。普通图片按视觉配置处理。
- 语音设置支持 DeepSeek 官方、OpenAI 语音接口和自定义兼容服务。DeepSeek 官方复用 `DEEPSEEK_API_KEY`，OpenAI 官方复用 `OPENAI_API_KEY`。API Key 可以在账号面板中写入，面板读取时只显示配置状态。当前语音收发接到 QQ OneBot，语音合成失败时用文字回复。语音功能默认关闭。

### 3. 绑定账号和扫码登录

运行 `npm run accounts -- web` 启动独立的本机账号设置面板，默认地址为 `http://127.0.0.1:3790`。可用 `npm run accounts -- web --port 4800` 自定义端口，也可以给 `DSH_SPACE_ACCOUNTS_PORT` 设置默认值。面板不需要启动 DeepSeek Harness。

浏览器登录用户名是 `accounts`，访问密码为启动命令提示的本机 `panel-token` 文件内容。可通过 `DSH_SPACE_ACCOUNTS_TOKEN` 提供至少 24 个无空格字符的独立令牌。面板可修改回复节奏、分段、正在输入提示及连续来信的合并等待时间。运行中的伴侣在下次启动时读取这些设置。标灰的设置旁列有终端命令。

通过 EasyTier 访问时，可用 `npm run accounts -- web --easytier-ip <虚拟IPv4> --port 3790 --tls-cert <证书文件> --tls-key <私钥文件>`。面板绑定到指定虚拟地址，请从同一虚拟子网使用 HTTPS 打开。证书须包含该虚拟 IP，私钥仅允许文件所有者访问。

打开面板即可浏览当前项目的 Harness 会话。左侧可搜索会话标题，阅读区支持查找消息、加载更早消息和复制。`npm run accounts -- dialogues status` 查看发送权限，`npm run accounts -- dialogues on` 开启，`npm run accounts -- dialogues off` 关闭。首次启动默认为关闭。开启后，面板可用所选会话的近期文字继续纯文本对话。回复通过工具关闭的独立 Harness 配置生成，续聊记录单独存放在本机 `.accounts/`，原 Harness 会话以只读方式打开。

「伴侣」页可搜索、新增、编辑和删除长期记忆。编辑内容后，旧记录会退出检索，相关会话后续会重新检索记忆。「回复模型」可以保存 DeepSeek API Key，保存后显示配置状态。

QQ 可在账号面板填写联系人和接入配置。在可信终端运行 `npm run accounts -- qq-panel-code`（原生安装版用 `deepseek-space accounts qq-panel-code`），把一次性授权码填入 QQ 表单，十分钟内可完成一次保存或生成绑定码。面板只显示接入和绑定状态，已保存的账号标识和凭据不会返回浏览器。留空保留现有值，配置保存后由伴侣在下次启动时读取。

首次交互式原生安装会询问 QQ 接入方式，升级保留已有选择。源代码部署可运行 `npm run accounts -- setup-qq` 打开同一菜单。Docker Compose 部署可在面板容器中用 `docker compose exec panel deepseek-space accounts setup-qq` 接入已有服务或选择官方 Bot。

1. 本机部署 NapCat。安装时先填写主人 QQ 号，也就是用来给伴侣发私聊的号码。安装器通过原作者的 GHCR NodeLoader 镜像部署 NapCat，并自动写入 OneBot 运行配置和 DeepSeek Space 的连接设置。NapCat 页面用于扫码授权。有 Docker 时，可用 `npm run accounts -- setup-qq napcat --image <本机镜像名> --owner-qq <主人QQ号>` 使用已导入的兼容镜像。有经过校验的 NodeLoader 根文件系统时，Linux 也可在 Bubblewrap 中运行。OneBot 和 NapCat 登录页分别监听本机 3001 和 6099。DeepSeek Space 启动时会拉起选定的本机 NapCat。
2. 接入已有 NapCat 或兼容的 OneBot。填写主人 QQ 号和正向 WebSocket 地址。需要令牌的外部连接使用 `wss://`，令牌可在本机终端隐藏输入。无令牌的 `ws://` 可用于已自行保护的连接。
3. 使用官方 QQ Bot。填写 AppID、AppSecret 和回调端口，启动伴侣并完成腾讯回调验证，再从面板或用 `npm run accounts -- pair-qq` 生成绑定码，在五分钟内私聊发送给机器人。首次无交互安装默认选择这项。

终端仍可用 `npm run accounts -- qq`、`npm run accounts -- bilibili` 和 `npm run accounts -- douyin` 填写对应平台的联系人与接入配置。已有 QQ 绑定不会被首次安装流程覆盖。

B 站和抖音可从面板尝试远程扫码。抖音扫码后如要求短信或手机验证，在手机或原登录浏览器完成，再点「验证完成，保存并关闭」。面板最多等待十分钟验证。`npm run accounts -- verify bilibili` 或 `npm run accounts -- verify douyin` 检查本机保存的登录信息。个人微信可在面板通过官方 ClawBot 扫码授权，面板在需要时提供手机确认数字输入。当前实现保存机器人授权，伴侣自动收发待接入。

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
