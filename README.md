<p align="center">
  <img src="assets/logo.png" width="128" alt="@tensuuai/dsh-tensuu-pet logo" />
</p>

<h1 align="center">@tensuuai/dsh-tensuu-pet（天枢工作桌宠）</h1>

<p align="center">
  <a href="README.en.md"><strong>English</strong></a>
  &nbsp;·&nbsp;
  <a href="#实机界面预览">实机预览</a>
  &nbsp;·&nbsp;
  <a href="#设置面板">设置面板</a>
  &nbsp;·&nbsp;
  <a href="#六档工作状态与动画预览">动画预览</a>
  &nbsp;·&nbsp;
  <a href="#快速安装">快速安装</a>
  &nbsp;·&nbsp;
  <a href="#赞助支持sponsor">赞助支持</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@tensuuai/dsh-tensuu-pet"><img alt="npm version" src="https://img.shields.io/npm/v/@tensuuai/dsh-tensuu-pet?label=npm&color=blue" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-orange.svg" /></a>
  <img alt="DSH 0.3.x" src="https://img.shields.io/badge/DSH-0.3.x-8A2BE2" />
  <img alt="WebM Assets" src="https://img.shields.io/badge/assets-115%20WebM%20animations-ff69b4" />
  <a href="https://github.com/sponsors/TensuuAI"><img alt="GitHub Sponsors" src="https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=githubsponsors" /></a>
  <a href="https://ko-fi.com/izoyo"><img alt="Ko-fi" src="https://img.shields.io/badge/Support-Ko--fi-ff5e5b?logo=kofi&logoColor=white" /></a>
</p>

面向 **[DeepSeek Harness (DSH 0.3.x)](https://github.com/deepseek-ai/deepseek-harness)** 的轻量化工作型桌面透明桌宠插件。

它只运行在系统桌面的**透明悬浮置顶窗口**中（不在 DSH Web 界面内叠加冗余层），让你停留在编辑器、终端或浏览器专注工作时，能第一时间通过桌宠动作与气泡感知任务进展，并直接在桌宠浮卡上完成 **模型提问直答** 与 **工具权限审批**。

> **分支说明**：当前 `main` 分支为聚焦日常工作流的精简重构版（`@tensuuai/dsh-tensuu-pet`）；原版上游仓库的历史完整形态已归档在 [`dsh-pet`](https://github.com/TensuuAI/dsh-tensuu-pet/tree/dsh-pet) 分支以供查阅。

---

## 实机界面预览

以下为真实 Electron 透明悬浮窗联调 Cordis 宿主的实机截图：

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-idle-status.png" width="320" alt="桌面透明桌宠与工作进度气泡" /><br />
      <sub><strong>工作状态与进度气泡</strong>（脱敏展示当前工具与任务进展）</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-question-card.png" width="320" alt="模型提问直答卡片" /><br />
      <sub><strong>模型提问直答卡片</strong>（支持方案详情、单选/多选与自定义回答）</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-approval-card.png" width="320" alt="工具权限审批卡片" /><br />
      <sub><strong>工具权限桌面直批</strong>（一键批准本次或拒绝，不泄露敏感参数）</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-multi-queue.png" width="320" alt="多会话待办队列与角标" /><br />
      <sub><strong>多会话待办队列</strong>（待处理会话数红点 + 顶部标签自由切换）</sub>
    </td>
  </tr>
</table>

---

## 核心能力

- **模型提问桌面直答（`ask_user_question`）**：与 DSH 主界面并发监听 `user-questions/request`，支持单选、多选、自定义输入、多题批次、`plan-review` 方案详情与高风险确认；支持无 Web 在线时独立兜底、自动延长阻塞超时（`holdTimeout`），以及超时转入 `continued` 后的补答（`ctx.userQuestions.answer`）。默认采用**非打扰模式**（`autoExpandCard: false`：闪烁提醒环 + 红点角标，点击气泡或桌宠展开卡片）。
- **工具权限桌面直批（`approval/request`）**：并发接管工具权限审批请求，Web 离线时自动由桌宠接力，在浮卡内一键「批准本次（`allowed-once`）」或「拒绝（`rejected`）」，状态气泡仅显示工具名与摘要，不泄露敏感参数。
- **六档工作状态联动与 115 份透明动画**：实时跟随会话事件切换 `thinking` / `working` / `result` / `waiting` / `success` / `error` 六档动作与状态气泡。工作流待办只包括需要人工介入的事项：会话提问、权限审批、`plan-review` 方案确认、超时后的续答，以及 CUA 高风险确认。底部气泡始终显示最新一条未处理人工待办，直到该项被处理；工具执行摘要和整树静止后的 4 秒宽限都不会清掉或盖住它。模型 `todo/write` 任务清单不是工作流待办，不会出现在气泡里。没有未处理人工待办时，气泡回到思考、工具摘要、完成或出错等正常状态文案。工作状态动画会循环播放，偶发停在最后一帧或加载失败时会自动续播或重新同步。空闲期间可按配置随机轮播完整保留的 **115 份透明 VP9-Alpha WebM 动画**，也可关闭空闲随机动作，只循环待机动作。
- **桌面存在感与可靠性**：同一会话只保留最新一条系统通知；非终态工作状态若长时间没有新事件会自动回收；同一台机器只显示一只桌宠。宿主启动 helper 后会等待通信握手与窗口显示；单实例待命进程会保持存活，主实例退出后接管建窗。右键菜单和系统托盘可开关全屏隐藏、窗口置顶。
- **多会话并发待办队列**：多个会话同时等待提问、审批、方案确认、续答或高风险确认时，在桌宠与气泡上展示待处理会话数红点，与四类角标中的「待处理」计数一致；同一可见根会话下的多条待办（含其子代理）只计一个会话，卡片顶部按根会话提供标签切换、会话内列出该会话的待办条数并支持逐条切换，逐一处理清空。
- **统一根会话工作流与四类角标**：子代理和嵌套子代理归到可见根会话；`side` / `rewind` 保持独立。父回合结束但子任务仍在跑时，根会话继续显示「处理中」，不会提前报「已完成」。整棵树静止后再等 **4 秒**，才进入「已完成」或「有异常」并发送一次通知。打开对应会话、聚焦查看，或收到真人用户消息后，未读会清掉。子代理异常只让「处理中」短暂闪红，不记入「有异常」，也不发完成/失败通知。气泡上方叠放四类计数：`待处理` / `已完成` / `有异常` / `处理中`；同一可见根会话只计入一类，多条待办不会增加角标或红点数量。打开工作卡片时角标会隐藏，避免挡住关闭按钮。
- **角标与状态气泡对齐（`badgeAlign`）**：`right`（默认）保持当前靠右落点；`center` 对齐人物动画水平中线；`left` 把居右位置沿同一中线镜像。思考、执行、完成、出错、等待批准等状态气泡与四类角标一起移动。
- **系统原生通知与一键跳回原会话**：提问、审批、任务完成、报错与截断均发送系统通知；通过极简无头客户端跳转桥（`lib/client.js`），点击卡片「跳转原会话 ↗」或通知即可唤起 DSH 并切回对应会话。
- **气泡模式**：开启后隐藏鱼动画及其响应区域，仅保留状态气泡；卡片、菜单、点击气泡与拖动照常，适合常驻低干扰场景。
- **0.4 侧栏投影对齐与回退**：具备 0.4 会话状态源的主界面客户端按公开状态提交侧栏投影（来源实例、序号与待处理 / 处理中 / 异常未读 / 未读计数），宿主据此显示对齐徽章。支持严格对齐的宿主在首帧未就绪时就隐藏计数，不回退旧事件链计数；已就绪投影超过 24 秒无新帧同样隐藏；有可用投影恢复后重新显示。只有不支持严格对齐的宿主保持旧事件链口径。

---

## 六档工作状态与动画预览

插件内置完整 **115 份 640×360 透明背景 `.webm`（VP9-Alpha）动画**，以下展示核心工作状态与桌面互动预览（GIF 预览中透明底显示为页面背景色，实际播放为透明）：

**六档工作状态**（依次为：`thinking` 思考 / `working` 工作 / `result` 整理 / `waiting` 等待 / `success` 成功 / `error` 出错）

<p>
  <img src="docs/images/preview/work-thinking.gif" width="132" alt="工作状态-思考冒泡" title="thinking：思考冒泡" />
  <img src="docs/images/preview/work-working.gif" width="132" alt="工作状态-忙碌点按" title="working：忙碌点按" />
  <img src="docs/images/preview/work-result.gif" width="132" alt="工作状态-清点归档" title="result：清点归档" />
  <img src="docs/images/preview/work-waiting.gif" width="132" alt="工作状态-原地踱步张望" title="waiting：原地踱步张望" />
  <img src="docs/images/preview/work-success.gif" width="132" alt="工作状态-雀跃庆祝" title="success：雀跃庆祝" />
  <img src="docs/images/preview/work-error.gif" width="132" alt="工作状态-垂头叹气冒汗" title="error：垂头叹气冒汗" />
</p>

**待机、点击与拖拽反馈**

<p>
  <img src="docs/images/preview/idle-breathe.gif" width="132" alt="待机呼吸休闲" title="待机呼吸休闲" />
  <img src="docs/images/preview/click-wave.gif" width="132" alt="点击回应-元气挥手" title="点击回应-元气挥手" />
  <img src="docs/images/preview/drag-float.gif" width="132" alt="被鼠标拖拽悬空反馈" title="拖拽悬空反馈" />
</p>

**工作流待办气泡与右键开关**

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-todo-bubble.png" width="280" alt="气泡显示最新一条人工待办" /><br />
      <sub>有未处理提问时，气泡显示最新人工待办「要继续执行吗？」</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-tool-summary.png" width="280" alt="工具执行中仍保留人工待办气泡" /><br />
      <sub>工具仍在执行时，气泡继续显示人工待办，不被工具摘要盖住</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-todo-restored.png" width="280" alt="整树静止后仍保留审批待办" /><br />
      <sub>整树静止并经过宽限后，未处理的「等待批准：bash」仍留在气泡上</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-human-todo-plan-review.png" width="280" alt="方案确认待办气泡" /><br />
      <sub>方案确认显示为「方案确认：采用这版发布方案吗？」</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-human-todo-model-list-hidden.png" width="280" alt="模型任务清单不进入气泡" /><br />
      <sub>模型 <code>todo/write</code> 清单不是工作流待办，气泡保持「思考中…」</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-context-menu.png" width="280" alt="右键菜单中的空闲随机动作、置顶与全屏隐藏" /><br />
      <sub>右键菜单可切换空闲随机动作、窗口置顶和全屏时隐藏</sub>
    </td>
  </tr>
</table>

**根会话工作流角标与对齐**

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-parent-running.png" width="280" alt="父回合结束后子任务仍在处理" /><br />
      <sub>父回合已结束、子任务仍在跑：只显示「处理中」，不提前报完成</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-settled.png" width="280" alt="整树静止 4 秒后显示已完成" /><br />
      <sub>整棵树静止并经过 4 秒宽限后，显示「已完成」</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-badges.png" width="280" alt="四类工作流角标与等待批准气泡" /><br />
      <sub>四类角标：待处理 / 已完成 / 有异常 / 处理中，默认居右</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-card.png" width="280" alt="工作卡片按四类分组列出根会话" /><br />
      <sub>打开卡片后角标隐藏，卡片内按同样四类列出根会话</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-align-center.png" width="280" alt="角标与气泡居中对齐人物中线" /><br />
      <sub><code>center</code>：角标和状态气泡对齐人物动画中线</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-align-left.png" width="280" alt="角标与气泡按人物中线居左镜像" /><br />
      <sub><code>left</code>：按居右位置相对人物中线镜像</sub>
    </td>
  </tr>
</table>

**设置面板**

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-settings-light.png" width="420" alt="浅色主题下的天枢桌宠设置面板" /><br />
      <sub>浅色主题：分组卡片、尺寸滑动条与百分比输入</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-settings-dark.png" width="420" alt="深色主题下的天枢桌宠设置面板" /><br />
      <sub>深色主题：同一套设置面板随宿主主题切换</sub>
    </td>
  </tr>
</table>

**角色设定三视图**

<p align="center">
  <img src="docs/images/character-sheet.png" width="540" alt="大肥鱼女仆鲸鱼娘三视图" />
</p>

---

## 快速安装

环境要求：**Node.js `>= 22.12.0`**、**DeepSeek Harness `>=0.3.0-rc.2 <0.4.0 || ^0.4.0-rc.1`**。

```bash
# DSH Web Profile
dsh plugin --profile web add @tensuuai/dsh-tensuu-pet

# DSH Desktop Profile（如使用桌面客户端）
dsh plugin --profile desktop add @tensuuai/dsh-tensuu-pet
```

安装完成后重启对应的 DSH 进程即可生效；也可以在 DSH 设置页的「插件管理」中直接搜索并安装 `@tensuuai/dsh-tensuu-pet`。

### 兼容性说明

- **跨平台桌面支持**：支持 Windows / Linux / macOS。首次启动时会在 `$DSH_HOME/electron` 探测可用运行时；缺失或不完整时自动下载 Electron `45.5.0`，按平台校验 SHA-256，并用本机独占端口锁避免并发安装互相踩踏。也可通过绝对路径环境变量 `DSH_TENSUU_PET_ELECTRON` 指定已有可执行文件。
- **启动握手与单实例**：helper 需在时限内完成通信握手并显示窗口；待命实例会保持存活，接管建窗时重新进入握手计时。设置页可通过 stdin 发送显示、重置位置、切换卡片等即时动作。
- **无头环境自动降级**：在 Linux Headless（无 `DISPLAY` / `WAYLAND_DISPLAY`）等无图形环境下会自动跳过桌面窗口启动，不影响 DSH 主进程运行。
- **多显示器与缩放**：支持多屏工作区边界与高 DPI 缩放。DSH 设置页的「天枢桌宠」面板、右键菜单和系统托盘都可以改这些实际生效的选项，三端会互相同步。

### 设置面板

DSH 设置页中的「天枢桌宠」按分组卡片展示：

- **运行状态**：当前状态，以及显示桌宠、重置位置、重启桌宠、切换交互卡片
- **外观与窗口**：气泡模式开关、宠物名称输入、尺寸滑动条、百分比输入、`小` / `中` / `大` 预设、角标对齐（居左 / 居中 / 居右），以及置顶、全屏隐藏、系统托盘
- **提醒与互动**：自动弹卡、系统通知、点击音效、忽略定时任务回合
- **空闲动画**：随机动作、动作间隔

尺寸以 `sizePx` 落盘：默认 `340px` 对应 `100%`，可调范围 `180–640px`（`53%–188%`）。预设分别为 `260` / `340` / `440`。修改会立即局部写回，右键菜单或托盘改动后设置面板会自动刷新；`trayEnabled` 可在运行中创建或销毁托盘图标。

卡片或右键菜单打开时，点击面板外的空白区域会收起面板；该次点击由桌宠消费，不会传给下层应用。

### 配置项

| 字段                       | 默认值  | 说明                                                 |
| -------------------------- | ------- | ---------------------------------------------------- |
| `enabled`                  | `true`  | 是否启动桌面宠物                                     |
| `petBubbleMode`            | `false` | 气泡模式：隐藏鱼动画及其响应区域，仅保留状态气泡；卡片、菜单与拖动照常 |
| `petName`                  | ``      | 宠物名称，用于空闲气泡；留空显示默认名“大肥鱼”，最长 32 字           |
| `sizePx`                   | `340`   | 显示宽度，范围 180–640；设置面板按 100% = 340px 调节 |
| `badgeAlign`               | `right` | 状态气泡与四类角标的水平对齐：`right` 保持靠右，`center` 对齐人物中线，`left` 按居右位置相对人物中线镜像 |
| `autoExpandCard`           | `false` | 新提问或审批到达时是否自动展开卡片                   |
| `notificationsEnabled`     | `true`  | 是否发送系统通知；同一会话只保留最新一条             |
| `clickSoundEnabled`        | `true`  | 点击桌宠时是否播放内置音效                           |
| `idleRandomAnimations`     | `true`  | 空闲时是否随机轮播轻松小动作；关闭后只循环待机动作   |
| `idleAnimationIntervalSec` | `18`    | 空闲随机动作间隔秒数，范围 8–300                     |
| `alwaysOnTop`              | `true`  | 是否始终置顶；关闭后普通窗口可以盖住桌宠             |
| `hideOnFullscreen`         | `true`  | 前台窗口全屏时是否自动隐藏桌宠                       |
| `trayEnabled`              | `true`  | 是否显示系统托盘；可在运行中开关                     |
| `automationSilent`         | `false` | 是否忽略定时任务触发的回合                           |

下列字段仍会写入配置文件，但当前设置面板不展示，运行时也尚未接线：`corner`、`marginXPx`、`marginYPx`、`confineToScreen`、`revealScheme`。

全屏检测的平台边界：Windows 读取前台窗口矩形；Linux 依赖 `xdotool`，并且需要窗口管理器提供当前活动窗口。探测失败时保持显示。macOS 目前不做前台全屏检测，桌宠会保持显示。

---

## 项目结构

```text
├── src/
│   ├── index.ts                 # Cordis 函数式插件入口（Config / apply / inject / name）
│   ├── client/index.ts          # 无头客户端跳转桥，以及设置页里的桌宠配置面板
│   ├── host/                    # 宿主逻辑：提问/审批并发桥、会话状态监控、HTTP/Bridge 路由、Electron 子进程托管
│   └── shared/                  # 双端共享常量、Zod 配置模型、交互与通知纯类型
├── runtime/electron-helper/     # 独立 Electron 透明置顶窗口、dsh-pet:// Range 协议、系统托盘与玻璃拟态卡片 UI
├── assets/                      # 115 份透明 WebM 动画、通知图标、点击音效与插件 Logo
├── locale/                      # DSH 市场中英文元数据（zh.json / en.json）
├── docs/                          # README 展示图与开发规范文档（不打入 npm 包）
│   ├── images/                    # 实机截图、角色三视图与核心预览 GIF
│   └── cordis-optional-service-access.md  # Cordis 可选服务读取规范与缺陷修复记录
├── scripts/prepack-check.mjs    # 发包前产物与 115 份 WebM 完整性校验
├── scripts/verify-cordis-optional-services.mjs  # 真实 Cordis Context 集成验证（npm test 门禁）
└── cordis.patch.yml             # DSH 插件声明补丁
```

---

## 本地开发与校验

```bash
npm install
npm run verify
```

`npm run verify` 会依次执行构建（`tsdown` + `tsc -p tsconfig.types.json`）、TypeScript 类型检查（`tsc --noEmit`）、ESLint、Prettier 格式校验、`node:test` 单元测试、契约测试与 Cordis 可选服务集成验证，以及 `prepack-check` 发包资产自检。

### 宿主编码规范：Cordis 可选服务读取

插件保持 `inject: []`（不与宿主服务建立硬依赖）。Cordis Context 代理对未注入服务的**属性读取**直接抛错（`cannot get property "…" without inject`），可选链 `ctx.sessions?.get?.(...)` 在这一步已经抛出，运行时不起保护作用。所有宿主侧可选服务一律经 `resolveHostService(ctx, '<name>')`（`src/host/context.ts`，内部走 `ctx.get`，查不到返回 `undefined`）读取；`ctx.effect` / `ctx.on` / `ctx.logger` 等插件自身生命周期成员不受此限制。该语义由真实 Cordis Context 集成验证固定（`scripts/verify-cordis-optional-services.mjs`，经 `npm test` 门禁执行）：插件 fiber 内未注入服务属性直读抛错、`resolveHostService` 查不到返回 `undefined`，提问与审批瀑布流在宿主服务缺失和就绪两种形态下均正常收敛。问题模式、修复记录与排查要点见 [docs/cordis-optional-service-access.md](docs/cordis-optional-service-access.md)。

---

## 赞助支持（Sponsor）

如果这款工作桌宠对你的日常 DSH 工作流有帮助，欢迎通过以下渠道支持项目持续维护：

- [GitHub Sponsors（TensuuAI）](https://github.com/sponsors/TensuuAI)
- [Ko-fi（izoyo）](https://ko-fi.com/izoyo)

---

## 致谢与许可

- **代码许可**：本项目代码采用 [MIT License](LICENSE) 开源。
- **上游致谢与二次创作署名**：本项目基于开源项目 **[PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)** 衍生的工作流精简重构版，特此向原作者及社区贡献者致谢，并按上游二创约定保留原作者仓库链接（原版完整历史归档于本仓库 `dsh-pet` 分支）。
- **角色形象出处与授权**：宠物形象为社区二创的 DeepSeek「大肥鱼」（鲸鱼娘），**非 DeepSeek 官方形象**；原型「溟月」出自 B 站 [@上善无形](https://space.bilibili.com/4456176)，DeepSeek 版（女仆鲸鱼娘）设计出自 B 站 [@ZipZipPipe](https://space.bilibili.com/4168597)。角色形象与动画素材遵循 **[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)**（署名 · 非商业 · 相同方式共享，详见[原声明](https://www.bilibili.com/opus/1247156596114456581)），**不可用于任何形式的商业化用途**。
