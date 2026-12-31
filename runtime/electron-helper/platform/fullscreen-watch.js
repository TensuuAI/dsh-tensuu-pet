'use strict';
/**
 * 前台全屏判定：窗口矩形盖住显示器时视为全屏。探测失败时返回 false，保持桌宠显示。
 *
 * Windows 优先经 optionalDependencies 中的 koffi 直调 user32（零子进程），窗口矩形与
 * 显示器矩形（MonitorFromWindow + GetMonitorInfoW）同为物理像素，避免混合 DPI 下与
 * Electron screen DIP 边界的单位错配。koffi 绑定加载失败时回退到单次 PowerShell 调用：
 * 同一段 C# 一次取回前台窗口矩形与其最近显示器矩形（仍为物理像素，与原生同口径）；
 * 回退保持单飞，成功结果按 TTL 缓存，失败按有界指数退避重试且只诊断一次，期间返回
 * false（桌宠保持可见）。正常原生路径不创建任何外部进程。非 Windows 平台维持 xdotool。
 */
const { execFile } = require('node:child_process');

const RECT_COVER_TOLERANCE_PX = 2;
const MONITOR_DEFAULTTONEAREST = 2;
/** 回退首启含 PowerShell Add-Type 编译，宽限超时；后续探测走已编译路径，超时更短。 */
const POWERSHELL_FIRST_TIMEOUT_MS = 4000;
const POWERSHELL_PROBE_TIMEOUT_MS = 2500;
/** 成功判定结果的有效期：把 PowerShell 探测频率限制在每 5 秒至多一次。 */
const POWERSHELL_RESULT_TTL_MS = 5000;
/** 失败退避阶梯（毫秒），封顶 30 秒；成功后归零，不永久禁用回退。 */
const POWERSHELL_FAILURE_BACKOFF_MS = [2000, 5000, 15000, 30000];

const POWERSHELL_PROBE_SCRIPT =
  'Add-Type @"\nusing System;\nusing System.Runtime.InteropServices;\npublic class TensuuFgProbe {\n  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();\n  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);\n  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);\n  [DllImport("user32.dll")] public static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MONITORINFO mi);\n  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }\n  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public uint cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }\n  public static string Probe() {\n    IntPtr h = GetForegroundWindow();\n    if (h == IntPtr.Zero) return "";\n    RECT r;\n    if (!GetWindowRect(h, out r)) return "";\n    IntPtr m = MonitorFromWindow(h, 2);\n    if (m == IntPtr.Zero) return "";\n    MONITORINFO mi = new MONITORINFO();\n    mi.cbSize = (uint)Marshal.SizeOf(typeof(MONITORINFO));\n    if (!GetMonitorInfoW(m, ref mi)) return "";\n    return r.L + " " + r.T + " " + r.R + " " + r.B + " " + mi.rcMonitor.L + " " + mi.rcMonitor.T + " " + mi.rcMonitor.R + " " + mi.rcMonitor.B;\n  }\n}\n"@; [TensuuFgProbe]::Probe()';

/**
 * @param {{ x: number, y: number, width: number, height: number }} win
 * @param {{ x: number, y: number, width: number, height: number }} display
 * @param {number} [tolerance]
 * @returns {boolean}
 */
function rectCoversDisplay(win, display, tolerance = RECT_COVER_TOLERANCE_PX) {
  if (!win || !display) return false;
  return (
    win.x <= display.x + tolerance &&
    win.y <= display.y + tolerance &&
    win.x + win.width >= display.x + display.width - tolerance &&
    win.y + win.height >= display.y + display.height - tolerance
  );
}

/**
 * @param {string} command
 * @param {string[]} args
 * @returns {Promise<string>}
 */
function run(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 1200, windowsHide: true }, (error, stdout) => {
      if (error) resolve('');
      else resolve(String(stdout || ''));
    });
  });
}

const NATIVE_STATE_UNLOADED = 'unloaded';
const NATIVE_STATE_READY = 'ready';
const NATIVE_STATE_UNAVAILABLE = 'unavailable';

let nativeState = NATIVE_STATE_UNLOADED;
let nativeApi = null;

function loadNativeApi() {
  if (nativeState === NATIVE_STATE_READY) return nativeApi;
  if (nativeState !== NATIVE_STATE_UNLOADED) return null;
  if (process.platform !== 'win32') return null;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    koffi.struct('TENSUU_FG_RECT', {
      left: 'int32',
      top: 'int32',
      right: 'int32',
      bottom: 'int32',
    });
    const monitorInfoBytes = 40;
    const GetForegroundWindow = user32.func('void * __stdcall GetForegroundWindow()');
    const GetWindowRect = user32.func('bool __stdcall GetWindowRect(void *hWnd, _Out_ TENSUU_FG_RECT *lpRect)');
    const MonitorFromWindow = user32.func('void * __stdcall MonitorFromWindow(void *hwnd, uint32 dwFlags)');
    const GetMonitorInfoW = user32.func('bool __stdcall GetMonitorInfoW(void *hMonitor, void *lpmi)');
    nativeApi = {
      monitorInfoBytes,
      GetForegroundWindow,
      GetWindowRect,
      MonitorFromWindow,
      GetMonitorInfoW,
    };
    nativeState = NATIVE_STATE_READY;
  } catch (error) {
    nativeState = NATIVE_STATE_UNAVAILABLE;
    process.stderr.write(
      `[tensuu-pet] koffi binding unavailable, falling back to powershell fullscreen probe: ${error.message}\n`,
    );
  }
  return nativeApi;
}

/**
 * 物理像素坐标下的前台窗口矩形与其最近显示器矩形。任何失败返回 null（保守：非全屏）。
 * @returns {{ rect: { x: number, y: number, width: number, height: number }, monitor: { x: number, y: number, width: number, height: number } } | null}
 */
function readNativeForegroundRect() {
  const api = loadNativeApi();
  if (!api) return null;
  try {
    const hwnd = api.GetForegroundWindow();
    if (!hwnd) return null;
    const rect = { left: 0, top: 0, right: 0, bottom: 0 };
    if (!api.GetWindowRect(hwnd, rect)) return null;
    const hMonitor = api.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
    if (!hMonitor) return null;
    // MONITORINFO 以原始内存传入：koffi 3.1.1 对嵌套 struct 与 void* 以外参数不做出向回写，
    // Buffer 由 Win32 原地填充，按固定布局读取（cbSize=40 与 MONITORINFO 一致）。
    const info = Buffer.alloc(api.monitorInfoBytes);
    info.writeUInt32LE(api.monitorInfoBytes, 0);
    if (!api.GetMonitorInfoW(hMonitor, info)) return null;
    const monitorLeft = info.readInt32LE(4);
    const monitorTop = info.readInt32LE(8);
    const monitorRight = info.readInt32LE(12);
    const monitorBottom = info.readInt32LE(16);
    return {
      rect: { x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top },
      monitor: {
        x: monitorLeft,
        y: monitorTop,
        width: monitorRight - monitorLeft,
        height: monitorBottom - monitorTop,
      },
    };
  } catch {
    return null;
  }
}

let powershellInFlight = null;
/** @type {{ at: number, layout: { rect: { x: number, y: number, width: number, height: number }, monitor: { x: number, y: number, width: number, height: number } } } | null} */
let powershellCache = null;
let powershellFailures = 0;
let powershellBackoffUntil = 0;
let powershellDiagnosed = false;

/**
 * @param {string} output
 * @returns {{ rect: { x: number, y: number, width: number, height: number }, monitor: { x: number, y: number, width: number, height: number } } | null}
 */
function parseProbeOutput(output) {
  const parts = output.trim().split(/\s+/u).map(Number);
  if (parts.length !== 8 || parts.some((value) => !Number.isFinite(value))) return null;
  const rect = { x: parts[0], y: parts[1], width: parts[2] - parts[0], height: parts[3] - parts[1] };
  const monitor = { x: parts[4], y: parts[5], width: parts[6] - parts[4], height: parts[7] - parts[5] };
  if (!(rect.width > 0) || !(rect.height > 0) || !(monitor.width > 0) || !(monitor.height > 0)) return null;
  return { rect, monitor };
}

function writePowershellDiagnostic(detail) {
  if (powershellDiagnosed) return;
  powershellDiagnosed = true;
  process.stderr.write(
    `[tensuu-pet] powershell fullscreen probe failed, pet stays visible while probe retries with backoff: ${detail}\n`,
  );
}

/**
 * PowerShell 回退探测：同一段 C# 一次取回窗口矩形与最近显示器矩形（物理像素）。单飞，
 * 失败按有界退避重试并只诊断一次；任何异常解析为 null（保守非全屏）。
 * @returns {Promise<{ rect: { x: number, y: number, width: number, height: number }, monitor: { x: number, y: number, width: number, height: number } } | null>}
 */
function readPowershellLayout() {
  if (powershellInFlight) return powershellInFlight;
  const firstStart = powershellCache === null && powershellFailures === 0;
  powershellInFlight = new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_PROBE_SCRIPT],
      { timeout: firstStart ? POWERSHELL_FIRST_TIMEOUT_MS : POWERSHELL_PROBE_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        powershellInFlight = null;
        const layout = error ? null : parseProbeOutput(String(stdout || ''));
        if (layout) {
          powershellFailures = 0;
          powershellBackoffUntil = 0;
          powershellCache = { at: Date.now(), layout };
          resolve(layout);
          return;
        }
        powershellFailures += 1;
        const delay =
          POWERSHELL_FAILURE_BACKOFF_MS[Math.min(powershellFailures - 1, POWERSHELL_FAILURE_BACKOFF_MS.length - 1)];
        powershellBackoffUntil = Date.now() + delay;
        writePowershellDiagnostic(error ? String(error.message || error) : 'unparseable probe output');
        resolve(null);
      },
    );
  });
  return powershellInFlight;
}

/**
 * @returns {Promise<boolean>}
 */
async function powershellIsFullscreen() {
  const now = Date.now();
  if (powershellCache && now - powershellCache.at < POWERSHELL_RESULT_TTL_MS) {
    return rectCoversDisplay(powershellCache.layout.rect, powershellCache.layout.monitor);
  }
  if (now < powershellBackoffUntil) return false;
  const layout = await readPowershellLayout();
  return layout ? rectCoversDisplay(layout.rect, layout.monitor) : false;
}

/**
 * 非 Windows 平台的几何读取：Linux 用 xdotool；其他平台返回 null。
 * @returns {Promise<{ x: number, y: number, width: number, height: number } | null>}
 */
async function readForegroundRectPosix() {
  if (process.platform === 'linux') {
    const out = await run('xdotool', ['getactivewindow', 'getwindowgeometry', '--shell']);
    if (!out) return null;
    const read = (key) => {
      const match = out.match(new RegExp(`^${key}=(-?\\d+)$`, 'mu'));
      return match ? Number(match[1]) : NaN;
    };
    const x = read('X');
    const y = read('Y');
    const width = read('WIDTH');
    const height = read('HEIGHT');
    if (![x, y, width, height].every(Number.isFinite)) return null;
    return { x, y, width, height };
  }
  return null;
}

/**
 * @param {Array<{ bounds: { x: number, y: number, width: number, height: number } }>} displays
 * @returns {Promise<boolean>}
 */
async function foregroundIsFullscreen(displays) {
  if (process.platform === 'win32') {
    const native = readNativeForegroundRect();
    if (native) return rectCoversDisplay(native.rect, native.monitor);
    return powershellIsFullscreen();
  }
  const rect = await readForegroundRectPosix();
  if (!rect) return false;
  return displays.some((display) => rectCoversDisplay(rect, display.bounds));
}

module.exports = { foregroundIsFullscreen, rectCoversDisplay };
