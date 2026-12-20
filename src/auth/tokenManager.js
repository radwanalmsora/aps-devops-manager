'use strict';

const { EventEmitter } = require('events');
const { requestToken } = require('./oauth');
const { ApsError } = require('../errors');

const IDLE_MS = 2 * 60 * 60 * 1000; // stop background refresh after 2 h without use
const RETRY_MS = 30 * 1000;

/**
 * In-memory 2-legged token cache with automatic, proactive refresh.
 * Tokens are never written to disk. Concurrent requests share one in-flight call.
 */
class TokenManager extends EventEmitter {
  constructor({ getCredentials, getDefaultScopes, fetchFn = fetch, now = Date.now, log, endpoint }) {
    super();
    this.getCredentials = getCredentials;
    this.getDefaultScopes = getDefaultScopes;
    this.fetchFn = fetchFn;
    this.now = now;
    this.log = log;
    this.endpoint = endpoint;
    this._cache = new Map();
    this._inflight = new Map();
    this._timers = new Map();
    this._gen = 0;
  }

  _normalize(scopes) {
    const src = scopes && scopes.length ? scopes : this.getDefaultScopes();
    return [...new Set(src.map((s) => String(s).trim()).filter(Boolean))].sort();
  }

  async getToken(scopes, { force = false } = {}) {
    const creds = await this.getCredentials();
    if (!creds) {
      throw new ApsError('No APS credentials are configured.', {
        kind: 'no_credentials',
        hint: 'Run "APS: Add Credentials" and paste the Client ID and Client Secret of your APS app.',
      });
    }
    if (!creds.clientSecret) {
      throw new ApsError('The active profile has no Client Secret, so app (2-legged) access is unavailable.', {
        kind: 'no_secret',
        hint: 'Use "APS: Update Credentials" to add a Client Secret, or use 3-legged sign-in.',
      });
    }
    const list = this._normalize(scopes);
    const key = `${creds.profileId}|${list.join(' ')}`;
    const entry = this._cache.get(key);
    if (!force && entry && this.now() < entry.refreshAt) {
      entry.lastUsed = this.now();
      return entry.token;
    }
    return this._fetch(key, creds, list);
  }

  _fetch(key, creds, scopes) {
    const running = this._inflight.get(key);
    if (running) return running;
    const gen = this._gen;
    const p = (async () => {
      try {
        const t = await requestToken({
          fetchFn: this.fetchFn,
          endpoint: this.endpoint,
          clientId: creds.clientId,
          clientSecret: creds.clientSecret,
          params: { grant_type: 'client_credentials', scope: scopes.join(' ') },
        });
        const now = this.now();
        const lifetime = t.expiresIn * 1000;
        const skew = Math.min(5 * 60 * 1000, lifetime * 0.2);
        const entry = {
          token: t.accessToken,
          expiresAt: now + lifetime,
          refreshAt: now + lifetime - skew,
          scopes,
          profileId: creds.profileId,
          lastUsed: now,
        };
        if (gen === this._gen) {
          this._cache.set(key, entry);
          this._schedule(key, entry);
          this.emit('change');
        }
        return entry.token;
      } finally {
        this._inflight.delete(key);
      }
    })();
    this._inflight.set(key, p);
    return p;
  }

  _schedule(key, entry) {
    clearTimeout(this._timers.get(key));
    const delay = Math.max(1000, entry.refreshAt - this.now() + 500);
    const t = setTimeout(() => this._background(key), delay);
    if (t.unref) t.unref();
    this._timers.set(key, t);
  }

  async _background(key) {
    const entry = this._cache.get(key);
    if (!entry) return;
    if (this.now() - entry.lastUsed > IDLE_MS) {
      this._cache.delete(key);
      this._timers.delete(key);
      this.emit('change');
      return;
    }
    try {
      const creds = await this.getCredentials();
      if (!creds || creds.profileId !== entry.profileId || !creds.clientSecret) {
        this._cache.delete(key);
        this.emit('change');
        return;
      }
      await this._fetch(key, creds, entry.scopes);
      if (this.log) this.log.debug('Access token refreshed in the background.');
    } catch (e) {
      if (this.log) this.log.warn(`Background token refresh failed: ${e && e.message}`);
      const cur = this._cache.get(key);
      if (cur && this.now() < cur.expiresAt) {
        const t = setTimeout(() => this._background(key), RETRY_MS);
        if (t.unref) t.unref();
        this._timers.set(key, t);
      }
    }
  }

  /** Snapshot for UI: [{ scopes, expiresAt, profileId }] */
  entries() {
    return [...this._cache.values()].map((e) => ({ scopes: e.scopes, expiresAt: e.expiresAt, profileId: e.profileId }));
  }

  /** Drop every cached token (profile switch, credentials change, manual reset). */
  invalidate() {
    this._gen++;
    for (const t of this._timers.values()) clearTimeout(t);
    this._timers.clear();
    this._cache.clear();
    this.emit('change');
  }

  dispose() {
    this.invalidate();
    this.removeAllListeners();
  }
}

module.exports = { TokenManager };
