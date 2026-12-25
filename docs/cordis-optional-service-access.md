# 宿主编码规范：Cordis 可选服务读取

本文对应章节：README.md / README.en.md「本地开发与校验 → 宿主编码规范：Cordis 可选服务读取」。

## 问题模式

本插件在入口 `src/index.ts` 声明 `inject: []`，不与宿主服务建立硬依赖。Cordis Context 代理（`ReflectService`）对未注入服务的**属性读取**直接抛错：

```text
Error: cannot get property "sessions" without inject
```

可选链在这一步已经抛出，运行时不起任何保护作用：

```ts
// 错误写法：读取属性 ctx.sessions 本身就抛错，?. 无效
const title = ctx.sessions?.get?.(sessionId)?.header?.title?.trim();
```

TypeScript 把 `sessions` 声明为可选属性（`src/host/context.ts` 的 `HostContext`）只是编译期视角，掩盖了「未注入即抛错」的运行时语义。

## 真实语义（Cordis 运行时行为）

| 访问方式 | 行为 |
| --- | --- |
| 属性直读 `ctx.sessions` | 未注入时抛 `cannot get property "sessions" without inject` |
| `ctx.get('sessions')` | 经 `reflect.get`，查不到返回 `undefined`，不抛错 |
| `ctx.inject(['sessions'], fn)` | 动态热挂接；服务就绪后 `fn` 才执行 |

`ctx.effect` / `ctx.on` / `ctx.logger` 等插件自身生命周期成员不受此限制；只有宿主提供的服务键需要走安全入口。

## 统一写法

`src/host/context.ts` 提供 `resolveHostService`：

```ts
/**
 * 按名读取未注入的宿主可选服务。
 *
 * Cordis Context 代理对未注入服务的属性读取直接抛错，可选链没有保护作用；
 * `ctx.get` 经 `reflect.get` 查不到时返回 undefined，是唯一安全的动态读取入口。
 * 本插件保持 `inject: []`，所有可选服务读取必须经此函数。
 */
export function resolveHostService<T>(ctx: HostContext, name: string): T | undefined {
  return ctx.get?.<T>(name);
}
```

调用方式：

```ts
const sessions = resolveHostService<{ get?(id: string): HostSessionLike | undefined }>(ctx, 'sessions');
const parent = sessions?.get?.(parentId);
```

## 修复记录（2026-12-25）

触发场景：会话标题为空时，`exit_plan_mode`（DSH plan-mode 插件）经 `user-questions/request` 瀑布流到达本插件提问桥，回退路径读取 `ctx.sessions` 抛错，异常沿瀑布流传播，计划评审连续失败。

修复前同型缺陷共 6 处：

| 位置 | 原写法 |
| --- | --- |
| `src/host/interaction/questions-bridge.ts` `sessionMetaOf` | `ctx.sessions?.get?.(...)` |
| `src/host/interaction/questions-bridge.ts` `registerContinued` | `ctx.sessions?.get?.(...)` |
| `src/host/interaction/questions-bridge.ts` holdTimeout 与续答 | `ctx.userQuestions`、`ctx.agents` 属性直读 |
| `src/host/interaction/approval-bridge.ts` | `ctx.sessions?.get?.(...)` |
| `src/host/session/session-watch.ts` `rememberSession` | `ctx.sessions?.get` 属性直读 |
| `src/index.ts` webServer 挂接与 hostOrigin | `ctx.webServer ?? ctx.get?.('webServer')`（前半部分直读） |

全部改为经 `resolveHostService` 读取；`resolveHostLogger` 的 `ctx.logger?.(...)` 同步改为显式函数类型判断。

## 回归测试

该语义由真实 Cordis Context 的集成验证固定（`scripts/verify-cordis-optional-services.mjs`，经 `npm test` 门禁执行，命令：`node --experimental-strip-types --test scripts/verify-cordis-optional-services.mjs`）。验证在真实插件 fiber（`inject: []`）内注册两座桥接，事件走 `ctx.events.waterfall('user-questions/request' | 'approval/request')` 真实瀑布流：

- 插件 fiber 内未注入服务的属性直读抛 `cannot get property … without inject`；`resolveHostService` 查不到返回 `undefined`。
- 无标题提问与无标题审批在宿主不提供 `sessions`/`agents`/`userQuestions` 时正常入队，桌面作答后瀑布流收敛、队列清空，且不产生 inject 错误日志。
- 宿主 `provide('sessions', …)` 后，标题经 `resolveHostService` 从注册表解析。
- `continued` 提问经真实提供的 `userQuestions` 与 `agents` 完成 `answer` 续答；宿主服务缺失时返回结构化失败而不是抛错。
- `signal` 已取消的请求直接收敛（审批返回 `cancelled`，提问以 reject 收敛），不触碰任何服务。

## 排查要点

判断一段宿主侧代码是否属于该缺陷，按序检查：

1. 代码里有没有 `ctx.<service>` 形式的宿主服务属性读取（`sessions`、`agents`、`userQuestions`、`webServer`、`connection` 等）；
2. 该服务是否在插件 `inject` 数组中（本插件为 `[]`，一律不在）；
3. 命中即改为 `resolveHostService(ctx, '<name>')`。

客户端半侧（`src/client/`）不受影响：客户端上下文的 `ctx.get` 是标准读取入口，已按此写法。
