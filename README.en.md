<p align="center">
  <img src="assets/logo.png" width="128" alt="@tensuuai/dsh-tensuu-pet logo" />
</p>

<h1 align="center">@tensuuai/dsh-tensuu-pet</h1>

<p align="center">
  <a href="README.md"><strong>中文说明</strong></a>
  &nbsp;·&nbsp;
  <a href="#screenshots">Screenshots</a>
  &nbsp;·&nbsp;
  <a href="#settings-panel">Settings</a>
  &nbsp;·&nbsp;
  <a href="#work-status--animation-previews">Previews</a>
  &nbsp;·&nbsp;
  <a href="#install">Install</a>
  &nbsp;·&nbsp;
  <a href="#sponsor">Sponsor</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@tensuuai/dsh-tensuu-pet"><img alt="npm version" src="https://img.shields.io/npm/v/@tensuuai/dsh-tensuu-pet?label=npm&color=blue" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-orange.svg" /></a>
  <img alt="DSH 0.3.x" src="https://img.shields.io/badge/DSH-0.3.x-8A2BE2" />
  <img alt="WebM Assets" src="https://img.shields.io/badge/assets-115%20WebM%20animations-ff69b4" />
  <a href="https://github.com/sponsors/TensuuAI"><img alt="GitHub Sponsors" src="https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=githubsponsors" /></a>
  <a href="https://ko-fi.com/izoyo"><img alt="Ko-fi" src="https://img.shields.io/badge/Support-Ko--fi-ff5e5b?logo=kofi&logoColor=white" /></a>
</p>

A streamlined, work-focused desktop pet plugin for **[DeepSeek Harness (DSH 0.3.x)](https://github.com/deepseek-ai/deepseek-harness)**.

It runs strictly as a transparent, always-on-top **OS desktop companion** (no clutter overlaid inside the DSH Web UI) so you can stay focused in your IDE, terminal, or browser while immediately tracking agent progress and handling **model questions** and **tool approvals** straight from the floating pet card.

> **Branch note**: `main` hosts the streamlined, work-focused rebuild (`@tensuuai/dsh-tensuu-pet`). The original upstream full-featured edition is archived on the [`dsh-pet`](https://github.com/TensuuAI/dsh-tensuu-pet/tree/dsh-pet) branch for reference.

---

## Screenshots

Captured from the live transparent Electron desktop window connected to a Cordis host:

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-idle-status.png" width="320" alt="Transparent desktop pet with work progress bubble" /><br />
      <sub><strong>Work status & progress bubble</strong> (secret-safe tool & task summary)</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-question-card.png" width="320" alt="Direct answer card for ask_user_question" /><br />
      <sub><strong>Direct model question card</strong> (plan-review details, single/multi-select, custom input)</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-approval-card.png" width="320" alt="Tool permission approval card" /><br />
      <sub><strong>One-click tool approval</strong> (allow once or reject without leaking sensitive arguments)</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-multi-queue.png" width="320" alt="Multi-session pending queue and badge" /><br />
      <sub><strong>Multi-session pending queue</strong> (total badge count + top session switcher tabs)</sub>
    </td>
  </tr>
</table>

---

## Features

- **Direct Answer for Model Questions (`ask_user_question`)**: Intercepts `user-questions/request` in parallel with the DSH Web UI, supporting single-select, multi-select, custom free-text input, multi-question batches, `plan-review` details, and high-risk confirmations. Works even when DSH Web is offline (`NO_PROVIDER` fallback), extends blocking timeouts automatically (`holdTimeout`), and supports late answers for timed-out `continued` questions via `ctx.userQuestions.answer`. Defaults to non-intrusive mode (`autoExpandCard: false`: pulsing ring + badge count, click to expand).
- **Direct Tool Permission Approval (`approval/request`)**: Races alongside the DSH Web UI (and takes over gracefully when Web returns `unavailable`), allowing one-click `allowed-once` or `rejected` decisions from the desktop card while keeping sensitive tool arguments out of the status bubble.
- **6-Tier Work Status Animations & 115 WebM Assets**: Maps `thinking`, `working`, `result`, `waiting`, `success`, and `error` session events to dedicated animations and concise progress bubbles. A workflow todo is only an item that needs a person: a session question, a tool approval, a `plan-review` confirmation, a continued question after timeout, or a CUA high-risk confirmation. The bottom bubble always shows the latest unresolved human todo and keeps it until that item is handled; a tool summary or the 4s idle settle does not clear or cover it. The model's `todo/write` checklist is not a workflow todo and is not shown in the bubble. After every human todo is handled, the bubble returns to normal status text such as thinking, a tool summary, done, or error. Work animations loop, and recover if playback ends unexpectedly or fails to load. Idle playback can randomly cycle all **115 transparent VP9-Alpha WebM animations**, or stay quiet and only play the idle breathing loop.
- **Desktop Presence & Reliability**: Keeps only the latest system notification per session, clears stale non-terminal work states, and shows only one pet when multiple DSH hosts are running. After launch, the host waits for the helper handshake and a visible window; a standby helper stays alive and re-enters the handshake timer when it takes over. The context menu and tray can toggle hide-on-fullscreen and always-on-top.
- **Multi-Session Pending Queue**: Displays a numeric badge and session switcher tabs when multiple sessions simultaneously await questions, approvals, plan reviews, continued questions, or high-risk confirmations.
- **Unified Root-Session Workflow & Four Stacked Badges**: Subagent and nested-subagent events roll up to the visible root; `side` and `rewind` stay separate. If a parent turn ends while a child is still running, the root stays **Running** and does not announce completion early. After the whole tree is idle, a **4s** settle window must pass before the root becomes **Done** or **Error** and sends one notification. Opening or focusing that session, or receiving a real user message, clears unread. A subagent error only flashes **Running** briefly; it does not create an **Error** unread or a completion/error alert. Four counters stack above the bubble: `Waiting` / `Done` / `Error` / `Running` (`待处理` / `已完成` / `有异常` / `处理中`). Opening the work card hides the badges so they do not cover the close button.
- **Badge and Status-Bubble Alignment (`badgeAlign`)**: `right` (default) keeps the current right-side placement; `center` aligns to the character animation midline; `left` mirrors the right placement across that same midline. Thinking, working, completed, error, and waiting-approval bubbles move together with the four badges.
- **Native OS Notifications & One-Click Session Jump**: Sends native notifications on questions, approvals, completion, errors, and truncation; pairs with a tiny zero-DOM client bridge (`lib/client.js`) so clicking "Jump to session" or a notification brings DSH forward and opens the originating session.
- **Bubble Mode**: hides the fish animation and its hit area while keeping the status bubble, cards, menus, bubble clicks, and dragging, for low-distraction always-on use.
- **0.4 Sidebar Projection Alignment and Fallback**: on hosts that expose the 0.4 session-status sources, the main-window client submits a sidebar projection from public state (source instance, seq, and the waiting / running / error-unread / completed-unread counts) and the host shows alignment badges from it. Strict-alignment hosts hide the counts as soon as the first frame is not ready and do not fall back to legacy event-chain counts; a ready projection also hides after 24 seconds without a new frame, and the counts reappear once a usable projection returns. Only hosts without strict alignment keep the legacy event-chain mode.

---

## Work Status & Animation Previews

All **115 transparent 640×360 VP9-Alpha `.webm` animations** are bundled with the package. Below are GIF previews of the 6 work states and core desktop interactions (transparent areas match the page background in GIFs; actual `.webm` playback is fully transparent):

**6 Work States** (`thinking` / `working` / `result` / `waiting` / `success` / `error`)

<p>
  <img src="docs/images/preview/work-thinking.gif" width="132" alt="thinking" title="thinking" />
  <img src="docs/images/preview/work-working.gif" width="132" alt="working" title="working" />
  <img src="docs/images/preview/work-result.gif" width="132" alt="result" title="result" />
  <img src="docs/images/preview/work-waiting.gif" width="132" alt="waiting" title="waiting" />
  <img src="docs/images/preview/work-success.gif" width="132" alt="success" title="success" />
  <img src="docs/images/preview/work-error.gif" width="132" alt="error" title="error" />
</p>

**Idle, Click & Drag Feedback**

<p>
  <img src="docs/images/preview/idle-breathe.gif" width="132" alt="idle breathing" title="idle breathing" />
  <img src="docs/images/preview/click-wave.gif" width="132" alt="click wave" title="click wave" />
  <img src="docs/images/preview/drag-float.gif" width="132" alt="drag float" title="drag float" />
</p>

**Workflow Todo Bubble & Context Menu**

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-todo-bubble.png" width="280" alt="Bubble showing the latest human todo" /><br />
      <sub>While a question is pending, the bubble shows the latest human todo</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-tool-summary.png" width="280" alt="Human todo stays visible while a tool is running" /><br />
      <sub>A running tool does not replace the pending human todo with a tool summary</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-todo-restored.png" width="280" alt="Approval todo remains after the idle settle window" /><br />
      <sub>After the tree is idle and the settle window passes, an unresolved approval stays on the bubble</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-human-todo-plan-review.png" width="280" alt="Plan-review todo bubble" /><br />
      <sub>A plan review is shown as a human todo on the bubble</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-human-todo-model-list-hidden.png" width="280" alt="Model checklist is not shown as a workflow todo" /><br />
      <sub>The model's <code>todo/write</code> checklist is not a workflow todo; the bubble stays on thinking</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-context-menu.png" width="280" alt="Context menu toggles for random idle actions, always-on-top, and hide-on-fullscreen" /><br />
      <sub>The context menu can toggle random idle actions, always-on-top, and hide-on-fullscreen</sub>
    </td>
  </tr>
</table>

**Root-session workflow badges & alignment**

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-parent-running.png" width="280" alt="Parent turn ended while a child is still running" /><br />
      <sub>Parent turn ended, child still running: only Running, no early completion</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-settled.png" width="280" alt="Done badge after the 4s settle window" /><br />
      <sub>After the whole tree is idle and the 4s settle window passes: Done</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-badges.png" width="280" alt="Four stacked workflow badges and waiting-approval bubble" /><br />
      <sub>Four badges: Waiting / Done / Error / Running, default right alignment</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-card.png" width="280" alt="Work card grouping root sessions into the same four buckets" /><br />
      <sub>Opening the card hides the badges and lists roots in the same four groups</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-align-center.png" width="280" alt="Badges and bubble centered on the character midline" /><br />
      <sub><code>center</code>: badges and status bubble follow the character midline</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-workflow-align-left.png" width="280" alt="Badges and bubble mirrored left across the character midline" /><br />
      <sub><code>left</code>: mirrors the right placement across the character midline</sub>
    </td>
  </tr>
</table>

**Settings Panel**

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-settings-light.png" width="420" alt="Tensuu Pet settings panel in the light theme" /><br />
      <sub>Light theme: grouped cards, size slider, and percentage input</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-settings-dark.png" width="420" alt="Tensuu Pet settings panel in the dark theme" /><br />
      <sub>Dark theme: the same panel follows the host theme</sub>
    </td>
  </tr>
</table>

**Character Turnaround Sheet**

<p align="center">
  <img src="docs/images/character-sheet.png" width="540" alt="Character turnaround sheet" />
</p>

---

## Install

Requires **Node.js `>= 22.12.0`** and **DeepSeek Harness `>=0.3.0-rc.2 <0.4.0 || ^0.4.0-rc.1`**.

```bash
# DSH Web profile
dsh plugin --profile web add @tensuuai/dsh-tensuu-pet

# DSH Desktop profile
dsh plugin --profile desktop add @tensuuai/dsh-tensuu-pet
```

Restart DSH after installation (or install `@tensuuai/dsh-tensuu-pet` directly from the DSH Plugin Manager UI).

### Compatibility

- **Operating Systems**: Windows, Linux, and macOS. On first launch the plugin looks for a runtime under `$DSH_HOME/electron`; if it is missing or incomplete, it downloads Electron `45.5.0`, verifies the platform SHA-256, and uses a local exclusive port lock so concurrent installs do not collide. An existing binary can also be selected with the absolute-path environment variable `DSH_TENSUU_PET_ELECTRON`.
- **Handshake & Single Instance**: The helper must finish the communication handshake and show a window within the startup deadlines. A standby helper stays alive, and taking over re-arms the handshake timer. The settings page can send show, reset-position, and toggle-card actions over stdin.
- **Headless Environments**: Automatically detects Linux headless sessions (missing `DISPLAY` / `WAYLAND_DISPLAY`) and skips launching the desktop window without affecting the DSH host.
- **Multi-Monitor & DPI**: Respects multi-monitor work areas and mixed DPI scaling. The DSH settings page, pet context menu, and system tray can all change the live options, and the three surfaces stay in sync.

### Settings Panel

The DSH settings page section **Tensuu Pet** is grouped into cards:

- **Status**: current state, plus Show pet, Reset position, Restart pet, and Toggle work card
- **Appearance and window**: bubble mode toggle, pet name input, size slider, percentage input, `Small` / `Medium` / `Large` presets, badge alignment (`Left` / `Center` / `Right`), always-on-top, hide-on-fullscreen, and system tray
- **Alerts and interaction**: auto-open cards, system notifications, click sound, and ignore scheduled turns
- **Idle animation**: random idle actions and idle interval

Size is persisted as `sizePx`: the default `340px` is `100%`, and the adjustable range is `180–640px` (`53%–188%`). The presets are `260` / `340` / `440`. Changes write back immediately as a partial patch; the panel refreshes after context-menu or tray edits; `trayEnabled` can create or destroy the tray icon at runtime.

While a card or the context menu is open, clicking blank space outside the panel collapses it; that click is consumed by the pet and is not forwarded to the application underneath.

### Configuration

| Field                      | Default | Meaning                                                                      |
| -------------------------- | ------- | ---------------------------------------------------------------------------- |
| `enabled`                  | `true`  | Whether to launch the desktop pet                                            |
| `petBubbleMode`            | `false` | Bubble mode: hides the fish animation; keeps the bubble, cards, menus, and dragging      |
| `petName`                  | ``      | Pet name on the idle bubble; blank falls back to the built-in default name               |
| `sizePx`                   | `340`   | Display width, from 180 to 640; the settings panel treats 100% as 340px      |
| `badgeAlign`               | `right` | Horizontal alignment of the status bubble and four badges: `right` stays put, `center` follows the character midline, `left` mirrors the right placement |
| `autoExpandCard`           | `false` | Whether a new question or approval opens the card automatically              |
| `notificationsEnabled`     | `true`  | Whether to send system notifications; each session keeps only the latest one |
| `clickSoundEnabled`        | `true`  | Whether clicking the pet plays the built-in sound                            |
| `idleRandomAnimations`     | `true`  | Whether idle time plays random light animations; off loops the idle action   |
| `idleAnimationIntervalSec` | `18`    | Idle animation interval in seconds, from 8 to 300                            |
| `alwaysOnTop`              | `true`  | Whether the pet stays above other windows                                    |
| `hideOnFullscreen`         | `true`  | Whether to hide the pet while the foreground window is fullscreen            |
| `trayEnabled`              | `true`  | Whether to show the system tray icon; can be toggled at runtime              |
| `automationSilent`         | `false` | Whether turns triggered by scheduled tasks are ignored                       |

These persisted fields are not shown in the settings panel and are not wired at runtime yet: `corner`, `marginXPx`, `marginYPx`, `confineToScreen`, `revealScheme`.

Fullscreen detection limits: Windows reads the foreground window rectangle. Linux needs `xdotool` and a window manager that exposes the active window; if detection fails, the pet stays visible. macOS does not currently detect foreground fullscreen, so the pet stays visible.

---

## Project Layout

```text
├── src/
│   ├── index.ts                 # Functional Cordis plugin entry (Config / apply / inject / name)
│   ├── client/index.ts          # Headless client bridge and the pet settings panel
│   ├── host/                    # Question/approval bridges, session watcher, router, Electron launcher
│   └── shared/                  # Shared constants, Zod config schema, interaction & notify types
├── runtime/electron-helper/     # Transparent always-on-top Electron window, dsh-pet:// Range server, tray & card UI
├── assets/                      # 115 transparent WebM animations, notify icons, click sound, logo
├── locale/                      # DSH marketplace metadata (zh.json / en.json)
├── docs/                        # README screenshots & development notes (excluded from npm tarball)
│   ├── images/                    # Live screenshots, character sheet & core GIF previews
│   └── cordis-optional-service-access.md  # Cordis optional service access rules and fix record
├── scripts/prepack-check.mjs    # Prepack manifest & 115-WebM asset integrity check
├── scripts/verify-cordis-optional-services.mjs  # Real Cordis Context integration checks (npm test gate)
└── cordis.patch.yml             # DSH Cordis bundle patch
```

---

## Development

```bash
npm install
npm run verify
```

`npm run verify` runs the build (`tsdown` + `tsc -p tsconfig.types.json`), TypeScript typecheck (`tsc --noEmit`), ESLint, Prettier check, `node:test` unit tests, contract tests, and the real-Cordis optional-service integration checks, followed by `prepack-check` asset validation.

### Host coding rule: reading optional Cordis services

The plugin keeps `inject: []` (no hard dependency on host services). The Cordis Context proxy throws on a bare **property read** of an un-injected service (`cannot get property "…" without inject`); the optional chain `ctx.sessions?.get?.(...)` already throws at the property access, so it provides no runtime protection. All host-side optional services must be read through `resolveHostService(ctx, '<name>')` (`src/host/context.ts`, which goes through `ctx.get` and returns `undefined` when the service is absent); plugin lifecycle members such as `ctx.effect` / `ctx.on` / `ctx.logger` are not affected. The semantics are pinned by integration checks against a real Cordis Context (`scripts/verify-cordis-optional-services.mjs`, executed by the `npm test` gate): a bare property read of an un-injected service throws inside the plugin fiber, `resolveHostService` returns `undefined` when absent, and the question/approval waterfalls settle correctly both with and without the host services. See [docs/cordis-optional-service-access.md](docs/cordis-optional-service-access.md) for the problem pattern, fix record, and triage steps.

---

## Sponsor

If this plugin helps your daily DSH workflow, you can support ongoing development via:

- [GitHub Sponsors (TensuuAI)](https://github.com/sponsors/TensuuAI)
- [Ko-fi (izoyo)](https://ko-fi.com/izoyo)

---

## Acknowledgements & License

- **Code License**: Released under the [MIT License](LICENSE).
- **Upstream Attribution**: This plugin is a work-focused derivative rebuild based on **[PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)**. In accordance with the upstream project's derivative attribution terms, credit and link to the original repository are preserved here (and the original full-featured edition is archived on this repository's `dsh-pet` branch).
- **Character Origin & Asset License**: The mascot depicts the community fan-created DeepSeek "Da Fei Yu" (whale maid girl) and is **not an official DeepSeek mascot**. Original character "Mingyue" by [@上善无形](https://space.bilibili.com/4456176) on Bilibili; DeepSeek maid-whale design by [@ZipZipPipe](https://space.bilibili.com/4168597) on Bilibili. Character artwork and animation assets are licensed under **[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)** (Attribution · NonCommercial · ShareAlike — see the [original notice](https://www.bilibili.com/opus/1247156596114456581)) and **must not be used commercially**.
