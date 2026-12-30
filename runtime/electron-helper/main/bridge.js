'use strict';
/**
 * Electron Helper 与 DSH 宿主之间的双向通信桥 + `dsh-pet://` 自定义协议处理器。
 *
 * 渲染层通过 `dsh-pet://host/dsh-tensuu-pet/...` 发起普通 fetch / <video> 请求；
 * 主进程把它序列化为带前缀的 stdout JSON 行发给宿主，宿主处理完毕后 POST 回临时回环端口。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/bridge
 */
const fs = require('node:fs');
const http = require('node:http');
const { Readable } = require('node:stream');
const { parseRange } = require('../platform/range.js');

const BRIDGE_PREFIX = 'dsh-tensuu-pet-bridge:';
const REQUEST_TIMEOUT_MS = 35_000;
const DEGRADED_TIMEOUT_MS = 8_000;
const MAX_CONTROL_BODY_BYTES = 4096;
const CONTROL_ACTIONS = new Set(['show', 'reset', 'card']);
const HOST_ORIGIN = String(process.env.DSH_TENSUU_PET_HOST_ORIGIN || '').replace(/\/$/u, '');

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(payload));
}

/**
 * 创建并启动本地回环回调服务器，返回 `request()` 与协议注册方法。
 *
 * @param {{ token: string; onQuit: () => void; onControl: (action: string) => { ok: boolean; delivery?: string; error?: { code?: string; message?: string } } }} options
 */
function createBridge({ token, onQuit, onControl }) {
  let nextId = 1;
  /** @type {Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>} */
  const pending = new Map();
  let server = null;
  let degraded = false;
  let callbackReachable = true;

  function emitLine(payload) {
    try {
      process.stdout.write(`${BRIDGE_PREFIX}${JSON.stringify(payload)}\n`);
    } catch {
      /* 管道断开由 host-liveness 兜底退出 */
    }
  }

  function requestViaBridge(method, url, body) {
    const id = nextId++;
    const timeoutMs = degraded ? DEGRADED_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        degraded = true;
        reject(new Error('bridge request timeout'));
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      emitLine({
        type: 'request',
        id,
        method: String(method || 'GET').toUpperCase(),
        url,
        ...(typeof body === 'string' && body.length > 0 ? { body } : {}),
      });
    });
  }

  async function requestDirect(method, url, body, rangeHeader) {
    if (!HOST_ORIGIN) throw new Error('host origin unavailable');
    const headers = {};
    if (typeof body === 'string' && body.length > 0) headers['content-type'] = 'application/json';
    if (rangeHeader) headers.range = rangeHeader;
    const response = await fetch(`${HOST_ORIGIN}${url}`, {
      method,
      headers,
      body: typeof body === 'string' && body.length > 0 ? body : undefined,
    });
    if (response.status === 401 || response.status === 403) {
      const error = new Error(`direct host request rejected: ${response.status}`);
      error.code = 'AUTH_REJECTED';
      throw error;
    }
    return response;
  }

  async function request(method, url, body, rangeHeader) {
    if (degraded || !callbackReachable) {
      try {
        return await requestDirect(method, url, body, rangeHeader);
      } catch (error) {
        if (error && error.code === 'AUTH_REJECTED') {
          degraded = false;
        } else if (!callbackReachable) {
          throw error;
        }
      }
    }
    return requestViaBridge(method, url, body);
  }

  function start() {
    return new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        if (req.headers['x-pet-token'] !== token) {
          res.writeHead(403);
          res.end();
          return;
        }
        if (req.method === 'POST' && req.url === '/quit') {
          res.writeHead(200);
          res.end('ok');
          setImmediate(onQuit);
          return;
        }
        if (req.method === 'POST' && req.url === '/control') {
          if (typeof onControl !== 'function') {
            sendJson(res, 503, { ok: false, error: { code: 'helper-not-ready', message: '桌宠窗口尚未就绪' } });
            return;
          }
          const chunks = [];
          let size = 0;
          let tooLarge = false;
          req.on('data', (chunk) => {
            size += chunk.byteLength;
            if (size > MAX_CONTROL_BODY_BYTES) {
              tooLarge = true;
              return;
            }
            chunks.push(chunk);
          });
          req.on('end', () => {
            if (tooLarge) {
              sendJson(res, 413, { ok: false, error: { code: 'control-body-too-large', message: '控制请求体过大' } });
              return;
            }
            let message;
            try {
              message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
              sendJson(res, 400, { ok: false, error: { code: 'invalid-json', message: '控制请求不是有效 JSON' } });
              return;
            }
            const action = message && typeof message === 'object' ? message.action : undefined;
            if (typeof action !== 'string' || !CONTROL_ACTIONS.has(action)) {
              sendJson(res, 400, { ok: false, error: { code: 'invalid-action', message: '不支持的控制动作' } });
              return;
            }
            let result;
            try {
              result = onControl(action);
            } catch (error) {
              result = {
                ok: false,
                error: { code: 'helper-control-failed', message: String(error?.message || error) },
              };
            }
            if (result && result.ok === true) {
              sendJson(res, 200, { ok: true, delivery: result.delivery === 'dispatched' ? 'dispatched' : 'applied' });
              return;
            }
            const code = result?.error?.code || 'helper-control-failed';
            const text = result?.error?.message || '桌宠控制失败';
            sendJson(res, code === 'helper-not-ready' ? 503 : 502, { ok: false, error: { code, message: text } });
          });
          return;
        }
        if (req.method === 'POST' && req.url === '/respond') {
          const chunks = [];
          req.on('data', (chunk) => chunks.push(chunk));
          req.on('end', () => {
            res.writeHead(200);
            res.end('ok');
            try {
              const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const slot = pending.get(msg.id);
              if (!slot) return;
              pending.delete(msg.id);
              clearTimeout(slot.timer);
              slot.resolve(msg);
            } catch {
              /* 忽略损坏响应 */
            }
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        emitLine({ type: 'ready', port });
        probeCallbackPort(port).then((ok) => {
          callbackReachable = ok;
          if (!ok) {
            degraded = true;
            process.stderr.write(`[tensuu-pet] bridge callback port 127.0.0.1:${port} is unreachable\n`);
          }
        });
        resolve(port);
      });
    });
  }

  function buildFileResponse(filePath, contentType, rangeHeader) {
    let size = 0;
    try {
      size = fs.statSync(filePath).size;
    } catch {
      return new Response('not found', { status: 404 });
    }
    const parsedRange = parseRange(rangeHeader, size);
    if (parsedRange === 'unsatisfiable') {
      return new Response(null, {
        status: 416,
        headers: { 'content-range': `bytes */${size}` },
      });
    }
    if (parsedRange) {
      const stream = fs.createReadStream(filePath, { start: parsedRange.start, end: parsedRange.end });
      return new Response(Readable.toWeb(stream), {
        status: 206,
        headers: {
          'content-type': contentType,
          'accept-ranges': 'bytes',
          'content-range': `bytes ${parsedRange.start}-${parsedRange.end}/${size}`,
          'content-length': String(parsedRange.end - parsedRange.start + 1),
          'cache-control': 'public, max-age=3600',
        },
      });
    }
    const stream = fs.createReadStream(filePath);
    return new Response(Readable.toWeb(stream), {
      status: 200,
      headers: {
        'content-type': contentType,
        'accept-ranges': 'bytes',
        'content-length': String(size),
        'cache-control': 'public, max-age=3600',
      },
    });
  }

  function registerProtocol(protocol) {
    protocol.handle('dsh-pet', async (req) => {
      try {
        const urlObj = new URL(req.url);
        const routeUrl = `${urlObj.pathname}${urlObj.search}`;
        const method = req.method || 'GET';
        const body = method === 'POST' || method === 'PUT' || method === 'PATCH' ? await req.text() : undefined;
        const result = await request(method, routeUrl, body, req.headers.get('range'));
        if (typeof Response !== 'undefined' && result instanceof Response) return result;
        if (result.file) {
          return buildFileResponse(
            result.file,
            result.contentType || 'application/octet-stream',
            req.headers.get('range'),
          );
        }
        return new Response(result.body ?? '', {
          status: Number(result.status) || 200,
          headers: {
            'content-type': result.contentType || 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        });
      } catch (error) {
        return new Response(JSON.stringify({ ok: false, error: { code: 'bridge-error', message: String(error) } }), {
          status: 502,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }
    });
  }

  function probeCallbackPort(port) {
    return new Promise((resolve) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/respond',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': '2',
            'x-pet-token': token,
          },
          timeout: 1500,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        },
      );
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.end('{}');
    });
  }

  function close() {
    for (const slot of pending.values()) {
      clearTimeout(slot.timer);
      slot.reject(new Error('bridge closed'));
    }
    pending.clear();
    if (server) {
      try {
        server.close();
      } catch {
        /* 忽略 */
      }
      server = null;
    }
  }

  return { start, request, registerProtocol, close };
}

module.exports = { createBridge };
