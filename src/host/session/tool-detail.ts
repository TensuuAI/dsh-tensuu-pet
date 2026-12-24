/**
 * 将 DSH 工具调用与 todo/write 折叠成简洁的工作进度气泡文案。
 *
 * 必须始终成立：不回显任意参数值（防泄漏密钥或隐私路径），输出长度 ≤ TASK_TEXT_MAX_CHARS。
 * @module @tensuuai/dsh-tensuu-pet/host/session/tool-detail
 */
import { basename } from 'node:path';
import { clipText } from '../../shared/notify.ts';

/** 气泡进度文案最大码点数。 */
export const TASK_TEXT_MAX_CHARS = 36;

/** 不覆盖进度气泡的工具（已有专门状态档位或本身由 todo/write 处理）。 */
const SILENT_TOOLS = new Set([
  'todo_write',
  'ask_user_question',
  'create_goal',
  'get_goal',
  'update_goal',
  'exit_plan_mode',
]);

/** 常见 shell 命令简明工作描述。 */
const SHELL_COMMAND_LABELS: Readonly<Record<string, string>> = {
  'git status': '检查 Git 状态',
  'git diff': '查看代码改动',
  'git log': '查看提交记录',
  'git commit': '提交代码',
  'git push': '推送代码到远端',
  'git pull': '拉取最新代码',
  'git checkout': '切换分支',
  'git switch': '切换分支',
  npm: '运行 npm 命令',
  pnpm: '运行 pnpm 命令',
  yarn: '运行 yarn 命令',
  node: '运行 Node 脚本',
  python: '运行 Python 脚本',
  python3: '运行 Python 脚本',
  pytest: '运行测试套件',
  vitest: '运行 Vitest 测试',
  tsc: '运行 TypeScript 类型检查',
  eslint: '运行 ESLint 代码检查',
  docker: '执行 Docker 操作',
};

function safeParseObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function pickString(obj: Record<string, unknown> | null, keys: readonly string[]): string | null {
  if (!obj) return null;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

function shortFileName(rawPath: string): string {
  const normalized = rawPath.replace(/\\/gu, '/');
  return basename(normalized) || rawPath;
}

function summarizeShellCommand(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split(/\s+/u).filter(Boolean);
  const first = tokens[0]?.toLowerCase() ?? '';
  if (!first || !/^[a-z0-9._-]+$/u.test(first)) return '执行终端命令';
  const second = tokens[1]?.toLowerCase() ?? '';
  const pair = second && /^[a-z0-9-]+$/u.test(second) ? `${first} ${second}` : '';
  const fromPair =
    pair && Object.prototype.hasOwnProperty.call(SHELL_COMMAND_LABELS, pair) ? SHELL_COMMAND_LABELS[pair] : undefined;
  if (fromPair) return fromPair;
  const fromFirst = Object.prototype.hasOwnProperty.call(SHELL_COMMAND_LABELS, first)
    ? SHELL_COMMAND_LABELS[first]
    : undefined;
  if (fromFirst) return fromFirst;
  return clipText(`运行 ${first}`, TASK_TEXT_MAX_CHARS);
}

/** 从 `tool/call` 事件生成可读的一行工作进度；不需要展示时返回 null。 */
export function summarizeToolCall(event: Record<string, unknown>): string | null {
  const data = event.data as { name?: unknown; arguments?: unknown } | undefined;
  const toolName = typeof data?.name === 'string' ? data.name.trim() : '';
  if (!toolName || SILENT_TOOLS.has(toolName)) return null;
  const args = safeParseObject(data?.arguments);

  switch (toolName) {
    case 'read':
    case 'read_image': {
      const target = pickString(args, ['path', 'file_path', 'target_file']);
      return target ? clipText(`读取 ${shortFileName(target)}`, TASK_TEXT_MAX_CHARS) : '读取文件';
    }
    case 'write': {
      const target = pickString(args, ['path', 'file_path', 'target_file']);
      return target ? clipText(`写入 ${shortFileName(target)}`, TASK_TEXT_MAX_CHARS) : '写入文件';
    }
    case 'edit':
    case 'str_replace_editor': {
      const target = pickString(args, ['path', 'file_path', 'target_file']);
      return target ? clipText(`修改 ${shortFileName(target)}`, TASK_TEXT_MAX_CHARS) : '修改文件';
    }
    case 'glob': {
      const pattern = pickString(args, ['pattern', 'glob_pattern', 'path']);
      return pattern ? clipText(`查找 ${pattern}`, TASK_TEXT_MAX_CHARS) : '查找文件';
    }
    case 'grep': {
      const pattern = pickString(args, ['pattern', 'query']);
      return pattern ? clipText(`搜索 ${pattern}`, TASK_TEXT_MAX_CHARS) : '搜索代码';
    }
    case 'bash':
    case 'pwsh':
    case 'shell': {
      const cmd = pickString(args, ['command', 'cmd']);
      return cmd ? summarizeShellCommand(cmd) : '执行终端命令';
    }
    case 'web_search': {
      const query = pickString(args, ['query', 'q']);
      return query ? clipText(`联网搜索 ${query}`, TASK_TEXT_MAX_CHARS) : '联网搜索资料';
    }
    case 'web_fetch': {
      const url = pickString(args, ['url']);
      if (!url) return '抓取网页';
      try {
        return clipText(`访问 ${new URL(url).hostname}`, TASK_TEXT_MAX_CHARS);
      } catch {
        return '抓取网页';
      }
    }
    case 'subagent':
    case 'subagent_fork': {
      const desc = pickString(args, ['description', 'prompt']);
      return desc ? clipText(`子任务：${desc}`, TASK_TEXT_MAX_CHARS) : '委派子任务';
    }
    default:
      return '正在执行工具步骤…';
  }
}

/** 从 `todo/write` 事件提取当前进行中（最后一个 in_progress）或下一个待办项文案。 */
export function currentTodoTask(event: Record<string, unknown>): string | null {
  const todos = (event.data as { todos?: unknown } | undefined)?.todos;
  if (!Array.isArray(todos)) return null;
  let active: string | null = null;
  let firstPending: string | null = null;
  for (const item of todos) {
    const entry = item as { status?: unknown; content?: unknown } | null;
    const text = typeof entry?.content === 'string' ? entry.content.trim() : '';
    if (!text) continue;
    if (entry?.status === 'in_progress') active = text;
    else if (entry?.status === 'pending' && firstPending === null) firstPending = text;
  }
  const picked = active ?? firstPending;
  return picked ? clipText(picked, TASK_TEXT_MAX_CHARS) : null;
}
