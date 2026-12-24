# @tensuuai/dsh-tensuu-pet（天枢工作桌宠）

[![npm version](https://img.shields.io/npm/v/@tensuuai/dsh-tensuu-pet)](https://www.npmjs.com/package/@tensuuai/dsh-tensuu-pet)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![GitHub Sponsors](https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/TensuuAI)
[![Ko-fi](https://img.shields.io/badge/Support-Ko--fi-ff5e5b?logo=kofi&logoColor=white)](https://ko-fi.com/izoyo)

[English README](README.md)

面向 **DeepSeek Harness (DSH 0.3.x)** 的轻量化工作型桌面宠物插件。

只运行在系统桌面的透明悬浮置顶窗口中（不在 DSH Web 界面内额外叠加桌宠），让你在编辑器、终端或浏览器专注工作时，第一时间感知任务进度，并直接在桌宠卡片上完成模型提问回答与工具权限审批。

## 核心能力

- **模型提问桌面直答（`ask_user_question`）**：与 DSH 主界面并发接管 `user-questions/request`，支持单选、多选、自定义输入、多题批次、`plan-review` 方案详情、CUA 高风险确认、自动延长阻塞超时，以及超时进入 `continued` 状态的后置补答。
- **工具权限桌面直批（`approval/request`）**：收到工具执行审批请求时，直接在桌宠卡片上点击「批准本次」或「拒绝」。
- **六档工作状态动画与进度气泡**：实时映射 `thinking`、`working`、`result`、`waiting`、`success`、`error` 六档工作状态与简洁的工具/待办进度气泡，完整保留 115 份 `.webm` 动作资产并支持空闲随机轮播。
- **多会话待办队列**：多会话同时等待提问或审批时，显示红点待办计数徽标并在卡片顶部切换不同会话。
- **系统原生通知与一键跳回原会话**：提问、审批、完成、报错与截断均触发系统通知，点击即可展开卡片或直接唤起 DSH 并切回对应会话。

## 安装

```bash
dsh plugin --profile web add @tensuuai/dsh-tensuu-pet
```

## 本地开发与校验

```bash
npm install
npm run verify
```

`npm run verify` 会依次执行构建（`tsdown`）、类型检查（`tsc`）、ESLint、Prettier 格式校验、`node:test` 单元测试与发布产物自检。

## 赞助支持（Sponsor）

如果这款桌宠插件对你的日常 DSH 工作流有帮助，欢迎通过以下渠道支持项目持续维护：

- [GitHub Sponsors（TensuuAI）](https://github.com/sponsors/TensuuAI)
- [Ko-fi（izoyo）](https://ko-fi.com/izoyo)
