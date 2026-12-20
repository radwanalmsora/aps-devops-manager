'use strict';

const { APS_HOST } = require('../config');
const { ApsError, errorFromResponse, networkError } = require('../errors');
const { sleep, composeSignal } = require('../util');

const IDEMPOTENT = new Set(['GET', 'HEAD', 'PUT', 'DELETE']);

function retryAfterMs(res, attempt) {
  const h = res.headers && res.headers.get && res.headers.get('retry-after');
  const secs = h ? Number(h) : NaN;
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 30) * 1000;
  return Math.min(500 * 2 ** attempt, 8000);
}

/**
 * Thin authenticated HTTP client for developer.api.autodesk.com.
 * - attaches the right bearer token (app = 2-legged, user = 3-legged)
 * - retries 429 / transient 5xx with back-off
 * - refreshes once after a 401
 * - refuses to send a token to any other host
 */
class ApsClient {
  constructor({ tokens, userAuth, fetchFn = fetch, log, getTimeout = () => 60000, sleepFn = sleep }) {
    this.tokens = tokens;
    this.userAuth = userAuth;
    this.fetchFn = fetchFn;
    this.log = log;
    this.getTimeout = getTimeout;
    this.sleep = sleepFn;
  }

  _url(path, query) {
    let url;
    if (/^https?:\/\//i.test(path)) {
      url = new URL(path);
      if (url.origin !== APS_HOST) {
        throw new ApsError(`Refusing to send APS credentials to ${url.origin}.`, { kind: 'security' });
      }
    } else {
      url = new URL(APS_HOST + path);
    }
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  async _token(auth, scopes) {
    if (auth === 'none') return undefined;
    if (auth === 'user') return this.userAuth.getAccessToken();
    return this.tokens.getToken(scopes);
  }

  async request(path, opts = {}) {
    const { method = 'GET', query, headers = {}, body, auth = 'app', scopes, raw = false, signal, retries = 3, timeoutMs } = opts;
    const url = this._url(path, query);
    const isJsonBody = body !== undefined && body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
    const idempotent = IDEMPOTENT.has(method);
    let attempt = 0;
    let reauthed = false;

    for (;;) {
      const token = await this._token(auth, scopes);
      const h = { Accept: 'application/json', ...headers };
      if (token) h.Authorization = `Bearer ${token}`;
      if (isJsonBody) h['Content-Type'] = 'application/json';

      const started = Date.now();
      let res;
      try {
        res = await this.fetchFn(url, {
          method,
          headers: h,
          body: isJsonBody ? JSON.stringify(body) : body,
          signal: composeSignal(signal, timeoutMs || this.getTimeout()),
        });
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        if (attempt < retries && idempotent) {
          await this.sleep(retryAfterMs({ headers: null }, attempt), signal);
          attempt++;
          continue;
        }
        throw networkError(e);
      }
      if (this.log) this.log.debug(`${method} ${url.replace(APS_HOST, '')} -> ${res.status} (${Date.now() - started} ms)`);

      if (res.ok) {
        if (raw) return res;
        if (res.status === 204) return null;
        const text = await res.text();
        if (!text) return null;
        const t = text.trimStart();
        if (t[0] === '{' || t[0] === '[' || t[0] === '"') {
          try {
            return JSON.parse(text);
          } catch {
            /* fall through */
          }
        }
        return text;
      }

      if (res.status === 401 && !reauthed && auth !== 'none') {
        reauthed = true;
        if (auth === 'user') this.userAuth.dropAccessToken();
        else this.tokens.invalidate();
        continue;
      }
      const transient = res.status === 429 || (res.status >= 502 && res.status <= 504 && idempotent);
      if (transient && attempt < retries) {
        const wait = retryAfterMs(res, attempt);
        if (this.log) this.log.warn(`HTTP ${res.status} from APS, retrying in ${wait} ms`);
        await this.sleep(wait, signal);
        attempt++;
        continue;
      }
      throw await errorFromResponse(res, { url });
    }
  }
}

module.exports = { ApsClient };
