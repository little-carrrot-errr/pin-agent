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
   - 原生浏览器分栏布局（左侧本地 HTML 自动窄屏重排、绝不遮挡正文），支持亮色 / 暗色主题与「对话 | CLI 日志」双视图。
   - **四种输入方式自由组合**：① **划词即问**（悬浮毛玻璃胶囊 + 右键菜单）；② **全能 DOM / SVG 节点点选器**（支持平铺 `<rect>`+`<text>` 的内联 SVG 图表内部单框拾取，按 `↑` / `↓` 实时缩放选区层级）；③ **网页区域框选截图**（直接在左侧页面拖拽框选图表/表格/公式高清截图）；④ **`⌘V / Ctrl+V` 剪贴板粘贴截图、拖拽与上传图片**。
2. **兼容任意主流终端 CLI Agent**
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
2. 点击 **「加载已解压的扩展程序」**，选择本仓库下的 `packages/extension/dist` 目录（或直接前往 [GitHub Releases](https://github.com/little-carrrot-errr/pin-agent/releases) 下载最新 `pin-agent-chrome-extension-v0.4.2.zip` 解压后加载）；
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
将 `html-sticky-note` Skill 自动软链到 `~/.agents/skills/` 与 `~/.claude/skills/`，让你在终端直接使用 `agy` 或 `claude` 时也能按同一套自包含便签规范往 HTML 里种便签。

---

## 📄 开源协议

[MIT License](./LICENSE)
