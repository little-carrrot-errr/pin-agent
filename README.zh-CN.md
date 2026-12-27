# 📌 PinAgent（中文文档）

**中文** | [English](./README.md)

**把本地终端 CLI Agent（`agy`、`Claude Code`、`OpenCode`、`Gemini CLI`、`Codex`）基于真实代码仓考证出的结论，像图钉便签一样直接钉在任意本地 HTML 段落上——生成 100% 自包含、丢到任意云盘都能独立交互的单文件 HTML 知识笔记。**

---

## 💡 解决什么痛点？

在阅读本地 `.html` 技术长文、自建知识库、离线文档或论文网页时：
1. **切终端链路太碎**：每次遇到疑问都要切到终端 → 手动敲 `proxy_on` → `cd` 到对应代码仓库 → 启动 `agy` 或 `cc` → 复制粘贴原文段落去问；
2. **多 CLI 代理需求冲突**：例如 `agy` 需要开代理，而走内网网关的 `cc` / `opencode` 开了代理反而报错，或者换台电脑/网络又不需要代理；
3. **问答结论无法沉淀回原文**：终端里问完就散了，没法在 HTML 对应句子后形成**原地展开便签**，也没法几天后点开便签**恢复当时的 CLI 会话继续追问**；
4. **普通网页批注插件无法跨云盘便携**：市面上高亮插件把数据存在浏览器缓存或云端，把 `.html` 存到 iCloud / 飞书 / 百度网盘 / 手机打开时，批注全没了。

---

## ✨ 核心特性

1. **Chrome 原生并排侧栏（`chrome.sidePanel`）+ 四种上下文输入方式**
   - 原生浏览器分栏布局（左侧本地 HTML 自动窄屏重排、绝不遮挡正文），支持亮色 / 暗色主题与 **`对话 | 对话列表 | 日志`** 三段切换。
   - **四种输入方式自由组合**：① **划词即问**（悬浮毛玻璃胶囊 + 右键菜单）；② **全能 DOM / SVG 节点点选器**（支持平铺 `<rect>`+`<text>` 的内联 SVG 图表内部单框拾取，按 `↑` / `↓` 实时缩放选区层级）；③ **网页区域框选截图**（直接在左侧页面拖拽框选图表/表格/公式高清截图）；④ **`⌘V / Ctrl+V` 剪贴板粘贴截图、拖拽与上传图片**。
   - **引用片段一键回跳原 HTML 聚光灯定位**：输入框上方的待发送引用胶囊以及历史对话气泡中的引用条，均支持**单击直接平滑滚动回原 HTML 对应段落 / `<svg>` 图表节点并触发高亮聚光灯定位**（若目标位于折叠的 `<details>` 内会自动展开；若原标签页已关闭会自动重新打开）。
2. **终端模型 & 思考强度实时下拉切换 + 原生 Finder 选工作目录 + Resume 历史对话**
   - **动态同步终端可用模型与思考强度**：自动探测并缓存 `agy models`、`~/.claude/settings.json`、`codex`、`opencode`、`gemini` 支持的模型家族与思考强度（`Low / Medium / High / XHigh / Max`），侧边栏底部胶囊随时下拉切换；对话中途切换模型或思考强度时自动携带 `sessionId` 无损续接上下文。
   - **一键唤起 macOS Finder 选择工作目录**：无需手动复制路径，在侧边栏「工作目录」下拉菜单或设置页点击 **`📂 唤起 Finder 选择工作目录...`**（或一键选择 **`📄 当前 HTML 文件所在目录`**），即可切换 CLI 工作目录并自动生成隐私安全别名。
   - **按工作目录 Resume 历史 CLI 对话（告别每次重开空白上下文）**：点击侧边栏顶部 **`🕘 历史会话`**，自动检索当前工作目录（及其父子关联目录）下 `agy`、`Claude Code`、`Codex` 等终端或侧边栏产生过的历史会话，支持关键词实时搜索；选中即可还原历史问答记录并无缝 `--resume` 共享原会话完整上下文！
   - **多对话列表查询与并发不断流自由切换**：顶部 **`对话列表`** 页支持按工作目录与关键词检索所有 CLI 历史对话及当前活跃会话；当会话 A 正在后台流式推理时，可随时新建或切换到会话 B 并行提问（顶部实时显示 `1 ⟳` 并发角标），切回会话 A 毫秒级无损续看完整流式输出，收起侧边栏后台同样不断流。
   - **实时上下文窗口比例监控 & 一键 `/compact` 原生压缩**：底部环形进度胶囊实时展示当前会话活跃 Token 占用、窗口百分比（如 `178K · 18%`，超 `145K` 冷缓存变慢阈值自动预警）及前缀缓存命中率；支持在弹窗一键点击 **`⚡ 立即压缩上下文 (/compact)`** 或直接在输入框发送 `/compact`（及 `/compact 保留重点...`），4~8 秒原地浓缩长对话并继续追问。
   - **极简高信噪比回答 & `包名.类名:行号` 短路径引用**：内置回答与便签提炼规范自动剔除本机冗长绝对路径（`/Users/...`、`file:///...`），Java/Kotlin 类自动浓缩为 **`包名简写.类名:行号`**（如 `gateway.config.WebSocketConfig:142`），其他文件浓缩为短相对路径（如 `starter/pom.xml:58-76`），点击便签源码徽章依然一键模糊反解并直跳本地 IDE 对应行！
3. **兼容任意主流终端 CLI Agent**
   - 开箱内置 **`Antigravity (agy)`**、**`Claude Code (claude / cc)`**、**`OpenCode (opencode)`**、**`Gemini CLI (gemini)`**、**`OpenAI Codex (codex)`** 适配器，并支持在设置页添加任意自定义 CLI 命令模板。
3. **可视化按需 Proxy 中心（Per-CLI 进程级隔离 + 跨电脑自适应）**
   - 无需改 `.zshrc`，所有人在插件 **⚙️ 设置页**即可直接配置标准 `HTTP / SOCKS5` 代理 URL（跨 Mac / Win / Linux 通用）或 Shell 前置钩子（如 `proxy_on`，自动做存在性防呆检测，换到没配该函数的电脑自动跳过不报错）。
   - **每个 CLI 独立策略**：可给 `agy` 设 `智能按需 (Auto)`（毫秒级探测本地代理端口：代理软件开着才挂载，没开自动降级直连），同时给 `claude / opencode` 设 `纯净直连 (Off)`（显式剥离所有代理环境变量防污染），侧边栏顶部也可随时一键临时切换。
   - 自动注入 `NO_PROXY=localhost,127.0.0.1,...`，绝不误伤本地 Language Server 或内网地址。
4. **四维双向关联（正文 ↔ 便签 ↔ CLI 历史会话 ↔ 本地 IDE 源码）**
   - **正文 ↔ 便签**：行内高亮 `<mark>` + `📌 短标题 ▾` 胶囊触发器 + 原地展开卡片 + 右下角自动生成 `🗂️ 本页便签目录`（一键展开全部 / 点击跳转闪烁定位）。
   - **跨天无缝续聊（`--resume`）**：每张便签记录 `data-agent` 与 `data-session-id`；几天后复习点便签右上角的 **`💬 追问`**，直接恢复原 CLI 会话带着上次查过的源码上下文接着问，并原地更新该便签！
   - **源码徽章直跳 IDE**：点击便签上的 `GatewayDrainLifecycle.java:405` 徽章，一键唤起 IntelliJ IDEA / VS Code / Cursor / Antigravity 跳到对应行。
5. **无损外科手术式写回 & 100% 云盘便携 & 零隐私泄漏**
   - **外科手术式增量补丁**：通过可见文本偏移投影 + W3C `TextQuoteSelector` 前后缀匹配，只修改锚点句子与插入便签节点，**绝不重排或破坏你手写 HTML 的原有格式与脚本**（写盘前自动在 `.pin-backup/` 留备份）。
   - **~4KB 零依赖自包含运行时**：首次写入便签时自动注入一段约 4KB 的原生 CSS+JS。把生成的 `.html` 丢到任意云盘、发给别人或在 iPad 上打开（无需安装本插件），所有便签展开收起、目录跳转、三套主题皮肤（`Amber 暖黄仿真胶带` / `Clean 现代亮暗自适应` / `Margin 学术紫边`）100% 原生可用；而 `💬 追问` 等扩展专属按钮在无插件环境下自动隐身！
   - **隐私安全隔离**：代理账密与本机绝对路径（`/Users/xxx/...`）仅保存在本机 `~/.pin-agent/config.json` (`0600`)；HTML 内只记录仓库逻辑别名（如 `data-repo="summary-agent-chat"`），公开分享 0 隐私泄漏。
   - **默认代码仓只读安全锁 + 一键切换「✏️ 可改 HTML」直编模式**：
     - **`🔒 只读问答`（默认）**：引擎级硬禁 `write_file(*)`，回答后点「钉入折叠便签」**`0ms` 秒开完整预填**（含 Markdown 表格自动转 `.sn-table`），同时后台预热轻量提炼进程 **`~3s` 输出浓缩便签**（支持一键切换精炼版/完整原版）。
     - **`✏️ 可改 HTML`（直编模式）**：自动计算选中段落在数千行 HTML 中的**精确行号**喂给 CLI（无需盲扫全书），改前自动在 `.pin-backup/` 留快照，CLI 原地写入 `<svg>` 图表或对比表后**左侧网页自动无感刷新并保持当前阅读滚动高度**，支持一键 **`⏪ 撤销修改`** 字节级回滚。
   - **一键脱敏诊断与日志导出**：`CLI 日志` 页支持按 `全部 / 错误 / 工具` 筛选，一键 **`📋 复制诊断`** 或 **`💾 导出 .log`**（自动对代理账密做 `***` 脱敏）。

---

## 🤖 一句话交给你的 AI Agent 自动拉取并配置（强烈推荐）

现在大家都直接用自己的终端 Agent 拉项目配环境——本仓库根目录内置了专为 Agent 编写的自动化配置与验收手册 [`AGENTS.md`](./AGENTS.md)（及 [`CLAUDE.md`](./CLAUDE.md)）。直接把下面这句话发给你常用的 `agy` / `Claude Code` / `OpenCode` / `Cursor`：

```text
帮我拉取 https://github.com/little-carrrot-errr/pin-agent ，严格按照仓库里的 AGENTS.md 自动扫描发现我本机安装的 CLI Agent、每个 CLI 的代理/proxy_on 需求与本地代码仓库，跑通端到端 verify 自检后启动后台守护桥。
```

你的 Agent 会自动执行 `discover` → 按每个 CLI 是否走内网网关/海外接口配置独立代理隔离 → `verify` 真实回合自检 → 启动后台 Bridge，全程零手工排障。

---

## 🚀 手动快速上手

### 第一步：安装构建并启动本地守护桥 (Local Bridge)

```bash
git clone https://github.com/little-carrrot-errr/pin-agent.git
cd pin-agent
pnpm install
pnpm build

# 自检本机已安装的 CLI Agent 与代理端口状态
node packages/bridge/dist/cli.js doctor

# 推荐（macOS）：注册为开机自启、崩溃秒级自愈的独立后台服务（关闭终端也不掉线）
node packages/bridge/dist/cli.js service install

# 或在前台启动本地守护桥 (仅监听 127.0.0.1:17321)
pnpm start:bridge
```

### 第二步：在 Chrome 加载插件

1. 打开 Chrome 地址栏输入 `chrome://extensions`，开启右上角 **「开发者模式」**；
2. 点击 **「加载已解压的扩展程序」**，选择本仓库下的 `packages/extension/dist` 目录（或直接前往 [GitHub Releases](https://github.com/little-carrrot-errr/pin-agent/releases) 下载最新 `pin-agent-chrome-extension-v0.7.0.zip` 解压后加载）；
3. 点击 PinAgent 卡片的 **「详情」**，打开 **「允许访问文件网址 (Allow access to file URLs)」** 开关（Chrome 访问本地 `file://` HTML 必需）。

### 第三步：可视化配置代理与本地代码仓库

1. 点击浏览器工具栏 **📌 PinAgent** 图标 → **「⚙️ 代理、CLI Agent 与仓库设置」**；
2. 按需配置全局代理 URL（或 `proxy_on` 钩子），点 **「⚡ 测试代理端口连通性」** 验证，并为各 CLI 选择独立代理策略；
3. 在「本地代码仓库隐私别名映射」中添加你要关联考证的本地源码目录；
4. 用 Chrome 打开 `examples/demo-knowledge-page.html`（或你自己的任意本地 `.html` 知识页），划词选中任意句子即可开聊并钉入便签！

### 第四步（可选）：一键安装跨 CLI 通用 Skill

```bash
bash scripts/install-skill.sh
```
将 `html-sticky-note` Skill 自动安装到 `~/.agents/skills/` 与 `~/.claude/skills/`，让你在终端直接使用 `agy` 或 `claude` 时也能按同一套自包含便签规范往 HTML 里种便签。

---

## 🔄 如何更新到最新版本（升级指引）

升级过程中，你本机的 `~/.pin-agent/config.json`（代理配置、工作目录别名）以及所有 HTML 文件中已钉入的便签均 **100% 原样保留、不受影响**。

### 方式一：一句话交给你的 AI Agent 自动升级（最省心）

直接在终端对你的 `agy` / `Claude Code` / `OpenCode` 发送：

```text
帮我将本地的 PinAgent 升级到 GitHub 最新版本：进入我的 pin-agent 仓库执行 git pull --ff-only origin main && pnpm install && pnpm build，无损重启后台守护桥服务 (node packages/bridge/dist/cli.js service restart) 并检查 service status。
```
执行完毕后，只需在 Chrome 打开 `chrome://extensions` 点击 **PinAgent** 卡片上的 **🔄 刷新** 按钮即可。

### 方式二：一行命令一键升级（Git 克隆源码用户）

在 `pin-agent` 项目根目录运行内置升级脚本（自动完成拉取最新代码、重新构建、同步 Skill 及无损重启 macOS 守护桥服务）：

```bash
pnpm update:self
# 等价于: bash scripts/update.sh
```

或者分步手动执行：

```bash
cd /path/to/pin-agent
git pull origin main
pnpm install
pnpm build

# 若已安装为 macOS 后台自启服务（会自动等待进行中的对话流结束后无损重启）：
node packages/bridge/dist/cli.js service restart
node packages/bridge/dist/cli.js service status

# 若使用前台终端运行：在原终端按 Ctrl+C 停止后重新运行 pnpm start:bridge
```

最后一步：**刷新 Chrome 扩展前端**
1. 在 Chrome 打开 `chrome://extensions`；
2. 找到 **PinAgent** 卡片，点击右下角的 **🔄 刷新（Reload）** 图标（打开任何已有的 HTML 标签页无需重配，点选或划词会自动热注入新版页面脚本）。

### 方式三：Release 压缩包用户升级扩展

1. 前往 [GitHub Releases](https://github.com/little-carrrot-errr/pin-agent/releases) 下载最新版本的 `pin-agent-chrome-extension-vX.Y.Z.zip`；
2. 解压覆盖到你原先存放扩展的本地文件夹（同时按上述步骤更新并重启本地 `bridge` 守护桥）；
3. 打开 `chrome://extensions`，点击 **PinAgent** 卡片右下角的 **🔄 刷新** 图标即可（注：若扩展与本地守护桥有一端忘记刷新/重启，侧边栏顶部会自动给出版本未同步提示）。

---

## 📄 开源协议

[MIT License](./LICENSE)
