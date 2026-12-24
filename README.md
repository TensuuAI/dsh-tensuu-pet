# @tensuuai/dsh-tensuu-pet

A streamlined, work-focused desktop pet plugin for **DeepSeek Harness (DSH 0.3.x)**.

It runs strictly as a transparent, always-on-top **OS desktop companion** (no clutter inside the DSH Web UI) so you can stay focused in your IDE, browser, or terminal while immediately seeing when DSH needs your input, approval, or attention.

## Features

- **Direct Answer for Model Questions (`ask_user_question`)**: Intercepts `user-questions/request` in parallel with the DSH Web UI, supports single-select, multi-select, custom free-text answers, multi-question batches, `plan-review` details, CUA confirmations, blocking timeout hold, and timed-out `continued` questions.
- **Direct Tool Permission Approval (`approval/request`)**: Approve (`allowed-once`) or reject (`rejected`) tool execution requests directly from the floating desktop card without switching windows.
- **6-Tier Work Status Animations**: Reflects `thinking`, `working`, `result`, `waiting`, `success`, and `error` with concise tool/todo progress bubbles, plus idle random playback across all 115 WebM animation assets.
- **Multi-Session Pending Queue**: Numeric badge + session switcher tabs when multiple sessions await your input or approval simultaneously.
- **Native OS Notifications & One-Click Session Jump**: Native notifications on questions, approvals, task completion, errors, and truncation; click to open the pet card or jump straight back to the originating DSH session.

## Development

```bash
npm install
npm run verify
```

`npm run verify` runs build (`tsdown`), TypeScript typecheck, ESLint, Prettier check, Vitest unit/contract tests, and prepack manifest validation.
