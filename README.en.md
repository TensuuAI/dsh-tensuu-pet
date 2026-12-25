<p align="center">
  <img src="assets/logo.png" width="128" alt="@tensuuai/dsh-tensuu-pet logo" />
</p>

<h1 align="center">@tensuuai/dsh-tensuu-pet</h1>

<p align="center">
  <a href="README.md"><strong>中文说明</strong></a>
  &nbsp;·&nbsp;
  <a href="#screenshots">Screenshots</a>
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
- **6-Tier Work Status Animations & 115 WebM Assets**: Maps `thinking`, `working`, `result`, `waiting`, `success`, and `error` session events to dedicated animations and concise progress bubbles. When no tool is running, the bubble shows the current session todo; while a tool is running it switches to a secret-safe tool summary, then returns to the todo. Work animations loop, and recover if playback ends unexpectedly or fails to load. Idle playback can randomly cycle all **115 transparent VP9-Alpha WebM animations**, or stay quiet and only play the idle breathing loop.
- **Desktop Presence & Reliability**: Keeps only the latest system notification per session, clears stale non-terminal work states, and shows only one pet when multiple DSH hosts are running. The context menu and tray can toggle hide-on-fullscreen, always-on-top, and quiet idle.
- **Multi-Session Pending Queue**: Displays a numeric badge and session switcher tabs when multiple sessions simultaneously await questions or approvals.
- **Native OS Notifications & One-Click Session Jump**: Sends native notifications on questions, approvals, completion, errors, and truncation; pairs with a tiny zero-DOM client bridge (`lib/client.js`) so clicking "Jump to session" or a notification brings DSH forward and opens the originating session.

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

**Session Todo Bubble & Context Menu**

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-todo-bubble.png" width="280" alt="Bubble showing the current session todo" /><br />
      <sub>With no tool running, the bubble shows the current todo</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-tool-summary.png" width="280" alt="Bubble showing a secret-safe tool summary" /><br />
      <sub>While a tool is running, the bubble switches to the tool summary</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/pet-todo-restored.png" width="280" alt="Bubble restored to the current todo" /><br />
      <sub>After the tool finishes, the bubble returns to the current todo</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/pet-context-menu.png" width="280" alt="Context menu toggles for quiet idle, always-on-top, and hide-on-fullscreen" /><br />
      <sub>The context menu can toggle quiet idle, always-on-top, and hide-on-fullscreen</sub>
    </td>
  </tr>
</table>

**Character Turnaround Sheet**

<p align="center">
  <img src="docs/images/character-sheet.png" width="540" alt="Character turnaround sheet" />
</p>

---

## Install

Requires **Node.js `>= 22.12.0`** and **DeepSeek Harness `>= 0.3.0-rc.2 < 0.4.0`**.

```bash
# DSH Web profile
dsh plugin --profile web add @tensuuai/dsh-tensuu-pet

# DSH Desktop profile
dsh plugin --profile desktop add @tensuuai/dsh-tensuu-pet
```

Restart DSH after installation (or install `@tensuuai/dsh-tensuu-pet` directly from the DSH Plugin Manager UI).

### Compatibility

- **Operating Systems**: Windows, Linux, and macOS. Automatically discovers or downloads Electron for the transparent desktop window on first run.
- **Headless Environments**: Automatically detects Linux headless sessions (missing `DISPLAY` / `WAYLAND_DISPLAY`) and skips launching the desktop window without affecting the DSH host.
- **Multi-Monitor & DPI**: Respects multi-monitor work areas and mixed DPI scaling. The DSH settings page, pet context menu, and system tray can all change the live options, and the three surfaces stay in sync.

### Configuration

| Field                      | Default | Meaning                                                                      |
| -------------------------- | ------- | ---------------------------------------------------------------------------- |
| `enabled`                  | `true`  | Whether to launch the desktop pet                                            |
| `sizePx`                   | `340`   | Display width, from 180 to 640                                               |
| `autoExpandCard`           | `false` | Whether a new question or approval opens the card automatically              |
| `notificationsEnabled`     | `true`  | Whether to send system notifications; each session keeps only the latest one |
| `idleRandomAnimations`     | `true`  | Whether idle time randomly plays animations                                  |
| `idleAnimationIntervalSec` | `18`    | Idle animation interval in seconds, from 8 to 300                            |
| `idleQuietMode`            | `false` | When enabled, idle playback only uses the breathing loop                     |
| `alwaysOnTop`              | `true`  | Whether the pet stays above other windows                                    |
| `hideOnFullscreen`         | `true`  | Whether to hide the pet while the foreground window is fullscreen            |
| `trayEnabled`              | `true`  | Whether to show the system tray icon                                         |
| `automationSilent`         | `false` | Whether scheduled automation turns stay silent                               |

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
├── docs/images/                 # README screenshots, character sheet & core GIF previews (excluded from npm tarball)
├── scripts/prepack-check.mjs    # Prepack manifest & 115-WebM asset integrity check
└── cordis.patch.yml             # DSH Cordis bundle patch
```

---

## Development

```bash
npm install
npm run verify
```

`npm run verify` runs the build (`tsdown` + `tsc -p tsconfig.types.json`), TypeScript typecheck (`tsc --noEmit`), ESLint, Prettier check, `node:test` unit/contract tests, and `prepack-check` asset validation.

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
