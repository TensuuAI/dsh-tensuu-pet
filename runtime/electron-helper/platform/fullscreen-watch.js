'use strict';
/**
 * 前台全屏判定：窗口矩形盖住显示器时视为全屏。探测失败时返回 false，保持桌宠显示。
 */
const { execFile } = require('node:child_process');

/**
 * @param {{ x: number, y: number, width: number, height: number }} win
 * @param {{ x: number, y: number, width: number, height: number }} display
 * @param {number} [tolerance]
 * @returns {boolean}
 */
function rectCoversDisplay(win, display, tolerance = 2) {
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

/**
 * @returns {Promise<{ x: number, y: number, width: number, height: number } | null>}
 */
async function readForegroundRect() {
  if (process.platform === 'win32') {
    const script =
      'Add-Type @"\nusing System;\nusing System.Runtime.InteropServices;\npublic class Fg {\n  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();\n  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);\n  public struct RECT { public int L; public int T; public int R; public int B; }\n}\n"@; $r = New-Object Fg+RECT; [void][Fg]::GetWindowRect([Fg]::GetForegroundWindow(), [ref]$r); Write-Output "$($r.L) $($r.T) $($r.R) $($r.B)"';
    const out = await run('powershell.exe', ['-NoProfile', '-Command', script]);
    const parts = out.trim().split(/\s+/u).map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
    return { x: parts[0], y: parts[1], width: parts[2] - parts[0], height: parts[3] - parts[1] };
  }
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
  const rect = await readForegroundRect();
  if (!rect) return false;
  return displays.some((display) => rectCoversDisplay(rect, display.bounds));
}

module.exports = { foregroundIsFullscreen, rectCoversDisplay };
