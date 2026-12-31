/**
 * 拖动脚底对齐索引缓存：按资产名独立缓存，仅接受已索引的核心素材。索引被接受前对实际资产
 * 路径做体积核对（Range 探测返回的 content-range 总长或 content-length 必须等于索引声明的
 * source.bytes），防止索引与现用 WebM 错位；宿主忽略 Range 返回全量时只读响应头并立即取消
 * body，不搬运整段视频；没有可信体积信息（分块传输无长度）时拒绝索引并走逐帧像素回读。
 * 探测不可到达按瞬态退避重试；404/畸形/体积不符/无法核对永久回退到逐帧回读。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/renderer/drag-foot-index
 */
(function attachDragFootIndex(globalScope) {
  'use strict';

  const INDEX_VERSION = 1;
  const TRANSIENT_RETRY_DELAYS_MS = [2000, 5000, 15000, 60000];

  function normalizeFrames(assetName, doc) {
    if (!doc || doc.version !== INDEX_VERSION || doc.asset !== assetName || !Array.isArray(doc.frames)) return null;
    const frames = [];
    for (const frame of doc.frames) {
      if (!frame || !Number.isFinite(frame.t) || !Number.isFinite(frame.row)) continue;
      frames.push({ t: frame.t, row: frame.row });
    }
    if (frames.length === 0) return null;
    frames.sort((a, b) => a.t - b.t);
    return frames;
  }

  function declaredSourceOf(assetName, doc) {
    if (!doc || doc.version !== INDEX_VERSION || doc.asset !== assetName) return null;
    const source = doc.source && typeof doc.source === 'object' && !Array.isArray(doc.source) ? doc.source : null;
    if (!source || source.file !== `${assetName}.webm`) return null;
    const bytes = Number(source.bytes);
    const videoWidth = Number(doc.videoWidth);
    const videoHeight = Number(doc.videoHeight);
    const duration = Number(doc.duration);
    if (!Number.isFinite(bytes) || bytes <= 0) return null;
    if (!Number.isFinite(videoWidth) || videoWidth <= 0) return null;
    if (!Number.isFinite(videoHeight) || videoHeight <= 0) return null;
    if (!Number.isFinite(duration) || duration <= 0) return null;
    return { bytes, videoWidth, videoHeight, duration };
  }

  /**
   * @param {object} options
   * @param {string} options.apiBase 资源协议前缀。
   * @param {(input: string, init?: object) => Promise<any>} options.fetchImpl 取索引与探测素材的 fetch 实现。
   * @param {() => string[]} options.getIndexedAssets 当前允许缓存的素材名（拖动与待机两份）。
   * @param {() => number} [options.now] 可注入时钟，用于退避判定。
   */
  function createDragFootIndexCache(options) {
    const apiBase = options.apiBase;
    const fetchImpl = options.fetchImpl;
    const getIndexedAssets = options.getIndexedAssets;
    const now = options.now || (() => Date.now());
    const loaded = new Map();
    const pending = new Map();
    const failures = new Map();

    function indexedAssetAllowed(assetName) {
      if (typeof assetName !== 'string' || !assetName) return false;
      const indexed = getIndexedAssets() || [];
      return indexed.includes(assetName);
    }

    /** 实际资产路径核对：返回 match / mismatch / unknown（服务端未给体积）/ unreachable。 */
    async function probeServedSize(assetName, declaredBytes) {
      const url = `${apiBase}/assets/webm/${encodeURIComponent(assetName)}.webm`;
      let res;
      try {
        res = await fetchImpl(url, { headers: { range: 'bytes=0-0' }, cache: 'no-store' });
      } catch {
        return 'unreachable';
      }
      if (!res || !res.ok) {
        try {
          await res?.body?.cancel?.();
        } catch {
          /* body 可能已被消费或不存在 */
        }
        return 'unreachable';
      }
      const headers = res.headers;
      let verdict = 'unknown';
      if (res.status === 206) {
        const contentRange = typeof headers?.get === 'function' ? headers.get('content-range') : null;
        const total = /^\s*bytes\s+\d+-\d+\/(\d+)\s*$/u.exec(contentRange || '');
        if (total) verdict = Number(total[1]) === declaredBytes ? 'match' : 'mismatch';
      } else {
        const contentLength = Number(typeof headers?.get === 'function' ? headers.get('content-length') : NaN);
        if (Number.isFinite(contentLength) && contentLength > 0) {
          verdict = contentLength === declaredBytes ? 'match' : 'mismatch';
        }
      }
      try {
        await res.body?.cancel?.();
      } catch {
        /* body 可能已被消费或不存在 */
      }
      return verdict;
    }

    function settleFailure(assetName, kind, previousFailure) {
      pending.delete(assetName);
      if (kind === 'transient') {
        const previousCount = previousFailure && previousFailure.kind === 'transient' ? previousFailure.failures : 0;
        const count = previousCount + 1;
        const delay = TRANSIENT_RETRY_DELAYS_MS[Math.min(count - 1, TRANSIENT_RETRY_DELAYS_MS.length - 1)];
        failures.set(assetName, { kind: 'transient', failures: count, retryAfterMs: now() + delay });
        return null;
      }
      failures.set(assetName, { kind, failures: 1, retryAfterMs: 0 });
      return null;
    }

    function fetchIndex(assetName) {
      if (!indexedAssetAllowed(assetName)) return Promise.resolve(null);
      if (loaded.has(assetName)) return Promise.resolve(loaded.get(assetName));
      if (pending.has(assetName)) return pending.get(assetName);
      const previousFailure = failures.get(assetName);
      if (previousFailure && previousFailure.kind !== 'transient') return Promise.resolve(null);
      if (previousFailure && previousFailure.retryAfterMs > now()) return Promise.resolve(null);

      const promise = Promise.resolve()
        .then(() =>
          fetchImpl(`${apiBase}/assets/foot-index/${encodeURIComponent(assetName)}.json`, { cache: 'no-store' }),
        )
        .then(async (res) => {
          if (res.status === 404) return { kind: 'missing' };
          if (!res.ok) return { kind: 'transient' };
          let doc;
          try {
            doc = await res.json();
          } catch {
            return { kind: 'malformed' };
          }
          const source = declaredSourceOf(assetName, doc);
          if (!source) return { kind: 'malformed' };
          const frames = normalizeFrames(assetName, doc);
          if (!frames) return { kind: 'malformed' };
          const verdict = await probeServedSize(assetName, source.bytes);
          if (verdict === 'mismatch') return { kind: 'mismatch' };
          if (verdict === 'unknown') return { kind: 'unverified' };
          if (verdict === 'unreachable') return { kind: 'transient' };
          return { kind: 'doc', frames };
        })
        .catch(() => ({ kind: 'transient' }))
        .then((result) => {
          if (result.kind !== 'doc') return settleFailure(assetName, result.kind, previousFailure);
          pending.delete(assetName);
          const entry = { asset: assetName, frames: result.frames };
          loaded.set(assetName, entry);
          failures.delete(assetName);
          return entry;
        });
      pending.set(assetName, promise);
      return promise;
    }

    function lookup(assetName, mediaTime) {
      const entry = loaded.get(assetName);
      if (!entry || !Number.isFinite(mediaTime)) return null;
      const frames = entry.frames;
      if (mediaTime < frames[0].t - 0.002) return null;
      let low = 0;
      let high = frames.length - 1;
      let best = 0;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (frames[mid].t <= mediaTime + 0.001) {
          best = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      const row = frames[best].row;
      return row >= 0 ? row : null;
    }

    function prefetch() {
      const names = getIndexedAssets() || [];
      for (const name of names) {
        if (name) void fetchIndex(name);
      }
    }

    function status(assetName) {
      if (loaded.has(assetName)) return { state: 'loaded', failures: 0, retryAfterMs: 0 };
      if (pending.has(assetName)) return { state: 'pending', failures: 0, retryAfterMs: 0 };
      const failure = failures.get(assetName);
      if (!failure) return { state: 'idle', failures: 0, retryAfterMs: 0 };
      return { state: failure.kind, failures: failure.failures, retryAfterMs: failure.retryAfterMs };
    }

    return {
      fetchIndex,
      lookup,
      prefetch,
      status,
      has: (assetName) => loaded.has(assetName),
      loadedAssets: () => [...loaded.keys()],
    };
  }

  globalScope.TensuuDragFootIndex = { createDragFootIndexCache, INDEX_VERSION, TRANSIENT_RETRY_DELAYS_MS };
})(typeof window !== 'undefined' ? window : globalThis);
