'use strict';

const crypto = require('crypto');

function toBase64Url(input) {
  return Buffer.from(String(input), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function bufferToBase64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** URL-safe base64 URN of an OSS object, as Model Derivative expects it. */
function objectUrn(bucketKey, objectKey) {
  return toBase64Url(`urn:adsk.objects:os.object:${bucketKey}/${objectKey}`);
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${units[i]}`;
}

function formatDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function abortError() {
  const e = new Error('Operation cancelled');
  e.name = 'AbortError';
  return e;
}

function isAbort(e) {
  return !!e && e.name === 'AbortError';
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    let onAbort;
    const t = setTimeout(() => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      onAbort = () => {
        clearTimeout(t);
        reject(abortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** Combine an optional caller signal with a timeout. */
function composeSignal(signal, timeoutMs) {
  const signals = [];
  if (signal) signals.push(signal);
  if (timeoutMs && typeof AbortSignal.timeout === 'function') signals.push(AbortSignal.timeout(timeoutMs));
  if (signals.length === 0) return undefined;
  if (signals.length === 1) return signals[0];
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  return signal || signals[0];
}

/** Remove anything that looks like a credential from a log line. */
function redact(text, secrets = []) {
  let out = String(text);
  for (const s of secrets) {
    if (s && String(s).length >= 6) out = out.split(String(s)).join('***');
  }
  out = out
    .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
    .replace(/("?(?:access_token|refresh_token|client_secret|code_verifier|id_token)"?\s*[:=]\s*"?)[^"&\s,}]+/gi, '$1***');
  return out;
}

function safeJson(value, space = 2) {
  try {
    return JSON.stringify(value, null, space);
  } catch {
    return String(value);
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function randomHex(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

/** OSS bucket keys: 3-128 chars, lowercase letters, digits, "-", "_" and ".". */
function validateBucketKey(value) {
  if (!value) return 'Bucket key is required.';
  if (!/^[-_.a-z0-9]{3,128}$/.test(value)) {
    return 'Use 3-128 characters: lowercase letters, digits, "-", "_" or ".".';
  }
  return undefined;
}

function validateHttpsUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') return 'The callback URL must use https://';
    if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(u.hostname)) {
      return 'APS servers cannot reach localhost. Use a public URL (e.g. a tunnel or webhook.site).';
    }
    return undefined;
  } catch {
    return 'Enter a valid URL.';
  }
}

module.exports = {
  toBase64Url,
  bufferToBase64Url,
  objectUrn,
  formatBytes,
  formatDuration,
  abortError,
  isAbort,
  sleep,
  composeSignal,
  redact,
  safeJson,
  escapeHtml,
  randomHex,
  validateBucketKey,
  validateHttpsUrl,
};
