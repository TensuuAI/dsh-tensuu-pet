'use strict';
/**
 * 会话通知 tag：与宿主 `sessionNotifyTag` 同一套 FNV-1a 短哈希，避免 Windows 丢弃过长 tag。
 */

/**
 * @param {string} sessionId
 * @returns {string}
 */
function sessionNotifyTag(sessionId) {
  let hash = 0x811c9dc5;
  const text = String(sessionId || '');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).slice(0, 7);
}

module.exports = { sessionNotifyTag };
