<div align="center">

<img src="./docs/assets/logo.png" width="84" height="84" alt="PinAgent Logo" />

# PinAgent

**把本地终端 CLI Agent（`Claude Code`、`Antigravity agy`、`Codex`、`OpenCode`、`Gemini CLI`）基于真实代码仓考证出的结论，像图钉便签一样直接钉在任意本地 HTML 段落上——生成 100% 自包含、丢到任意云盘都能离线交互的单文件 HTML 知识笔记。**

[**简体中文**](./README.zh-CN.md) · [**English**](./README.md)

[解决什么痛点](#-为什么做-pinagent) · [可视化特性导览](#-可视化核心特性导览) · [一句话自动安装](#-30-秒一句话交给-ai-agent-自动拉取并配置强烈推荐) · [手动快速上手](#-手动快速上手) · [四维本地架构](#️-local-first-四维架构与隐私设计) · [无损升级](#-如何更新到最新版本)

[![Latest Release](https://img.shields.io/github/v/release/little-carrrot-errr/pin-agent?style=flat-square&color=d97706&label=release)](https://github.com/little-carrrot-errr/pin-agent/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)](./LICENSE)
[![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3%20原生并排侧栏-4f46e5?style=flat-square)](./packages/extension)
[![HTML Runtime](https://img.shields.io/badge/自包含运行时-~4KB%20零依赖-f59e0b?style=flat-square)](./packages/html-runtime)
[![Local First](https://img.shields.io/badge/Local--First-127.0.0.1%20纯本地隐私-0f172a?style=flat-square)](./packages/bridge)

</div>

<p align="center">
  <img src="./docs/assets/hero-workspace-zh.png" width="100%" alt="PinAgent Chrome 原生分栏工作台 —— 左侧本地 HTML 知识页与自包含便签 + 右侧多 CLI 源码考证侧栏" />
</p>

---

## 💡 为什么做 PinAgent？

在精读本地 `.html` 技术长文、架构深挖文档、SingleFile 保存的网页、arXiv HTML 论文或面试知识全书时，传统工作流一直存在四个断层：

1. **切终端链路太碎**：每次遇到疑问都要切回终端 → 手敲 `proxy_on` → `cd` 到对应微服务仓库 → 启动 `agy` 或 `claude` → 来回复制粘贴原文；
2. **多 CLI 代理策略打架**：比如 `agy` / `codex` 必须走代理或 `proxy_on`，而走公司内网网关的 `claude` / `opencode` 一旦挂上 `HTTP_PROXY` 反而报错断连，换台电脑或网络又要手改配置；
3. **问答结论无法沉淀回原文**：终端里考证完就散落在历史记录里，既没法在 HTML 原句或 `<svg>` 图表旁形成**可折叠便签**，也没法几天后复习时**一键恢复当时的 CLI 上下文接着追问**；
4. **市面网页高亮插件无法跨云盘便携**：普通批注插件把数据锁在浏览器缓存或私有云端，一旦把 `.html` 放进 **iCloud / 飞书 / 百度网盘 / Google Drive / iPad** 打开，批注瞬间全部消失。

### 方案横向对比

| 核心能力 | 普通网页高亮 / 剪藏插件 | 传统手切终端 CLI (`claude` / `agy`) | 📌 **PinAgent** |
| :--- | :---: | :---: | :---: |
| **关联本地 Git 源码仓真实考证** | ❌ | ✅ *(需手动切目录粘贴)* | ✅ **自动挂载目录 + `包名.类名:行号` 精准引用** |
| **单 `.html` 文件跨云盘离线便携** | ❌ *(锁死浏览器缓存/云账号)* | ❌ *(关终端即散落)* | ✅ **仅注入 `~4KB` 原生运行时，任意设备直开可交互** |
| **隔天点便签无损续聊原上下文** | ❌ | ⚠️ *(需手动翻找会话 ID)* | ✅ **点击便签 `💬 追问` 直接 `--resume` 原 CLI 会话** |
| **每个 CLI 独立按需代理隔离** | 不涉及 | ❌ *(需手敲 `proxy_on`/`off`)* | ✅ **`<30ms` 端口探活 / `proxy_on` / 纯净剥离直连** |
| **`<svg>` 内部单节点拾取 & 框选截图** | ❌ | ❌ | ✅ **4 种多模态拾取 + 引用单击聚光灯回跳原网页** |
| **上下文窗口比例监控 & `/compact`** | 不涉及 | ✅ *(仅终端内可见)* | ✅ **底部实时环形进度胶囊 + 一键 ~4s 原地 `/compact`** |

---

## ✨ 可视化核心特性导览

### 1. Chrome 原生并排侧边栏 + 4 种多模态拾取 + 双模式安全写回

- **绝不遮挡正文的原生分栏**：基于 Chrome `chrome.sidePanel` 原生并排嵌入，左侧本地 HTML 自动窄屏自适应重排，右侧以清晰时间线实时流式展示思考过程、工具调用与考证正文。
- **4 种上下文拾取自由组合**：
  1. **划词即问**：选中文字弹出毛玻璃胶囊（或右键菜单），基于 W3C `TextQuoteSelector` 精准锚定；
  2. **全能 DOM / 内联 `<svg>` 子节点点选器（`🎯`）**：支持直接深入平铺 `<rect>` + `<text>` 的内联 `<svg>` 架构图内部拾取单个模块框，按 `↑` / `↓` 实时缩放 DOM 层级；
  3. **网页区域框选高清截图（`✂️`）**：在左侧页面直接拖拽框选复杂架构图、表格或公式送入常驻多轮 CLI；
  4. **`⌘V / Ctrl+V` 剪贴板粘贴、拖拽与上传图片**。
- **引用与改动处一键聚光灯回跳**：点击任意对话气泡上的引用条（或直编完成横幅上的 **`📍 定位修改处`**），自动展开折叠的 `<details>`、平滑滚动到原 HTML 对应段落或 `<svg>` 节点并触发高亮脉冲。
- **`🔒 只读问答` ↔ `✏️ 可改 HTML` 双模式一键切换**：
  - **`🔒 只读问答`（默认）**：引擎级硬禁 `write_file(*)` 保护源码仓；点「钉入折叠便签」**`0ms` 秒开预填**（Markdown 表格自动转 `.sn-table`），并支持 AI 一键提炼高密度便签。
  - **`✏️ 可改 HTML`（原地直编）**：自动推算选中段落在数千行大 HTML 中的**精确行号**喂给 CLI，一步到位原地插入 `<svg>` 对比图或速查表；写前自动在 `.pin-backup/` 留快照，写后**自动保持滚动高度刷新左侧网页**，并支持一键 **`⏪ 撤销修改`** 字节级回滚。

---

### 2. 100% 自包含单文件 HTML 便签 & 四维双向互联

<p align="center">
  <img src="./docs/assets/bento-portable-notes-zh.png" width="100%" alt="100% 自包含单文件 HTML 便签 —— 三套内置皮肤与跨云盘离线便携对比" />
</p>

- **零外部服务依赖、跨云盘永久可用**：采用可见文本投影算法做**零格式破坏的外科手术式增量补丁**，首次落盘仅注入约 **4KB** 零依赖原生 CSS+JS。把 `.html` 同步到 **iCloud、飞书云文档、百度网盘、Google Drive 或发给没装插件的同事 / iPad 打开**，三套主题皮肤（`Amber 暖黄胶带` / `Clean 现代亮暗自适应` / `Margin 学术紫边`）与右下角 **`🗂️ 本页便签目录`** 100% 原生可展开交互，而扩展专属按钮自动优雅隐身！
- **四维双向关联（正文 ↔ 便签 ↔ CLI 历史会话 ↔ 本地 IDE 源码）**：
  - 每张便签记录 `data-agent` 与 `data-session-id`；几天后复习点 **`💬 追问`**，无缝 `--resume` 恢复当时查过源码的 CLI 会话继续深挖并原地更新便签；
  - 自动将冗长本机路径浓缩为 **`包名.类名:行号`**（如 `tx.TccFreezeCoordinator:142`）或短相对路径，点击源码徽章一键模糊反解并唤起 **IntelliJ IDEA / VS Code / Cursor / Antigravity** 跳到对应行。

---

### 3. Per-CLI 按需代理隔离 · 多对话不断流切换（`1 ⟳`）· 4 秒原生 `/compact`

<p align="center">
  <img src="./docs/assets/bento-cli-proxy-zh.png" width="100%" alt="可视化 Per-CLI 按需代理隔离矩阵、多对话并发切换与实时上下文 /compact 压缩" />
</p>

- **可视化按需 Proxy 中心（进程级隔离 + 跨电脑防呆）**：无需手动编辑 `.zshrc`，在插件设置页即可配置 HTTP/SOCKS5 代理或 `proxy_on` 钩子（换到未定义该函数的电脑自动跳过不报错）。可给 `agy` 设 **`智能按需 (Auto)`**（`<30ms` 探测本地代理端口：开着才挂载，没开自动降级直连），同时给 `claude / opencode` 设 **`纯净直连 (Off)`**（显式剥离代理环境变量防内网网关报错），并自动注入 `NO_PROXY` 保护本地与内网服务。
- **终端模型 / 思考强度下拉 + 原生 Finder 选目录 + 历史会话检索**：实时同步各终端 CLI 可用模型与思考强度（`Low ~ Max`），一键唤起 **macOS Finder** 选择工作目录，支持检索并直接 Resume 终端历史对话。
- **多对话列表并发不断流切换（`对话 | 对话列表 1⟳ | 日志`）**：会话 A 在后台读源码流式输出时，可随时新建或切换到会话 B 并行提问（甚至临时收起侧边栏），切回毫秒级无损续看完整流式进度。
- **实时上下文窗口比例环 & 一键 `/compact` 原生压缩**：输入框底部环形进度胶囊实时显示当前活跃上下文 Token 与窗口百分比（如 `210K · 21%`，超 `145K` 冷缓存变慢阈值自动琥珀色预警），点击即可查看前缀缓存命中率并一键执行 **`⚡ 立即压缩上下文 (/compact)`**（或直接输入 `/compact 保留重点...`），常驻进程内约 **4 秒**原地生成浓缩检查点。

#### 开箱兼容的主流终端 CLI Agent

| 终端 CLI Agent | 命令名 | 常驻多轮进程池 (`stream-json`) | 原生会话续聊 (`--resume`) | 实时上下文占比 & `/compact` |
| :--- | :--- | :---: | :---: | :---: |
| **Antigravity** | `agy` | ✅ | ✅ | ✅ (`checkpoint`) |
| **Claude Code** | `claude` (`cc`) | ✅ | ✅ | ✅ (`compact_boundary`) |
| **OpenAI Codex** | `codex` | ⚡ *(单轮流式)* | ✅ | ➖ |
| **OpenCode** | `opencode` | ⚡ *(单轮流式)* | ✅ | ➖ |
| **Gemini CLI** | `gemini` | ⚡ *(单轮流式)* | ✅ | ➖ |
| **自定义 CLI** | *任意命令模板* | ⚡ | 可配置 | ➖ |

---

## 🏗️ Local-First 四维架构与隐私设计

<p align="center">
  <img src="./docs/assets/workflow-architecture-zh.png" width="100%" alt="PinAgent Local-First 四维双向系统架构图" />
</p>

- **纯本地回环与 Origin 防护**：`@pin-agent/bridge` 仅绑定 `127.0.0.1:17321`，强制校验 Chrome 扩展身份与自定义预检头，彻底阻断恶意网页 CSRF 与 DNS Rebinding 探测。
- **公开分享 0 隐私泄漏**：代理账密与本机绝对路径（`/Users/xxx/...`）仅保存在本机 `~/.pin-agent/config.json`（`0600` 权限）；写回 HTML 的只有仓库逻辑别名（如 `data-repo="payment-gateway"`）与短源码引用，连一键导出的 `.log` 诊断包也会自动将代理凭证脱敏为 `***`。

```text
pin-agent/
├── packages/
│   ├── shared/          # 共享 TypeScript 协议、多 CLI 预设、模型上下文窗口规格与便签模板
│   ├── html-runtime/    # ~4KB 零依赖自包含便签 CSS + JS 运行时（脱离插件独立交互）
│   ├── bridge/          # 本地守护桥 (127.0.0.1:17321)：常驻 CLI 进程池、按需代理、外科手术式 HTML 补丁器
│   └── extension/       # Chrome Manifest V3 扩展：原生并排侧栏、DOM/<svg> 点选与框选截图、可视化设置中心
├── skills/
│   └── html-sticky-note/# 跨 CLI 通用 Skill（兼容 agy、Claude Code、OpenCode、Gemini CLI）
└── examples/
    └── demo-knowledge-page.html
```

---

## 🤖 30 秒一句话交给 AI Agent 自动拉取并配置（强烈推荐）

本仓库根目录内置了专为终端 Coding Agent 编写的自动化部署与真机验收手册 [`AGENTS.md`](./AGENTS.md)（及 [`CLAUDE.md`](./CLAUDE.md)）。直接复制下面这句话发给你常用的 **`Claude Code` / `agy` / `Codex` / `OpenCode` / `Cursor`**：

```text
帮我拉取 https://github.com/little-carrrot-errr/pin-agent ，严格按照仓库里的 AGENTS.md 自动扫描发现我本机安装的 CLI Agent、每个 CLI 的代理/proxy_on 需求与本地代码仓库，跑通端到端 verify 自检后启动后台守护桥。
```

你的 Agent 会自动完成 `discover` 环境扫描 → 为各 CLI 配置独立代理隔离 → `verify` 真实回合连通验收 → 注册后台自愈守护桥服务，全程无需手工排障。

---

## 🚀 手动快速上手

### 第一步：构建并启动本地守护桥（需 `Node.js >= 20` 与 `pnpm`）

```bash
git clone https://github.com/little-carrrot-errr/pin-agent.git
cd pin-agent
pnpm install && pnpm build

# 自检本机已安装的 CLI Agent 与本地代理端口状态
node packages/bridge/dist/cli.js doctor

# 推荐（macOS）：注册为开机自启、崩溃秒级自愈的后台 LaunchAgent 服务（关终端也不掉线）
node packages/bridge/dist/cli.js service install

# 或在前台终端直接运行（仅监听 http://127.0.0.1:17321）
pnpm start:bridge
```

### 第二步：在 Chrome 加载扩展

1. 在 Chrome 打开 `chrome://extensions`，开启右上角 **「开发者模式」**；
2. 点击 **「加载已解压的扩展程序」**，选择仓库下的 `packages/extension/dist` 目录（或前往 [GitHub Releases](https://github.com/little-carrrot-errr/pin-agent/releases) 下载最新 `pin-agent-chrome-extension-v0.7.0.zip` 解压后加载）；
3. 点击 PinAgent 卡片的 **「详情」**，打开 **「允许访问文件网址 (Allow access to file URLs)」** 开关（访问本地 `file://` HTML 必需）。

### 第三步：可视化配置代理与工作目录

1. 点击浏览器工具栏 **📌 PinAgent** → **「⚙️ 设置」**；
2. 按需配置代理 URL 或 `proxy_on` 钩子，点 **「测试端口连通性」** 并为不同 CLI 选择代理策略（`智能按需 Auto` / `强制开启 On` / `纯净直连 Off`）；
3. 点击 **「📂 唤起 Finder 选择目录」** 绑定要考证的源码仓库，用 Chrome 打开 [`examples/demo-knowledge-page.html`](./examples/demo-knowledge-page.html) 或你自己的任意本地 `.html` 页面即可划词开聊！

### 第四步（可选）：安装跨 CLI 通用 `html-sticky-note` Skill

```bash
bash scripts/install-skill.sh
```
一键同步到 `~/.agents/skills/` 与 `~/.claude/skills/`，让你在纯终端里用 `agy` 或 `claude` 时也能直接往任意本地 HTML 种入同款自包含便签。

---

## 🔄 如何更新到最新版本

升级过程 **100% 原样保留** `~/.pin-agent/config.json` 配置与所有 HTML 中已钉入的便签：

```bash
cd /path/to/pin-agent
pnpm update:self
# 等价于: bash scripts/update.sh（自动拉取最新代码 + 构建 + 同步 Skill + 无损热重启后台守护桥）
```

随后打开任意页面侧边栏，直接点击顶部版本提示横幅上的 **`🔄 一键重载扩展`**（或在 `chrome://extensions` 点击刷新图标）即可秒级生效。

---

## 🌟 典型使用场景

- **技术全书 / 源码深挖笔记 / 面试八股精读**：遇到抽象结论直接关联本地微服务仓库考证真实调用链与行号，原地钉成折叠速查卡或插入 `<svg>` 对比图；
- **arXiv HTML 论文（`ar5iv`）与 SingleFile 离线网页精读**：一边看论文公式，一边框选截图让本地 CLI 对照 PyTorch / Rust 源码实现推导，整份 `.html` 自动通过 iCloud 多端同步；
- **团队架构评审 RFC 与线上故障复盘报告**：将考证好源码行号的交互式单文件 `.html` 直接发到飞书 / 企微群，全组同事无需装任何插件即可点开每处 `📌` 便签查看底层依据。

---

## 🤝 参与贡献与开源协议

欢迎提交 Issue、PR 或扩展更多终端 CLI Agent 适配器！如果 **PinAgent** 帮到了你的日常源码阅读与知识沉淀，欢迎点亮右上角 **⭐ Star**，让更多开发者看到这个项目。

[MIT License](./LICENSE) © Wang Zhuohang (`little-carrrot-errr`)
