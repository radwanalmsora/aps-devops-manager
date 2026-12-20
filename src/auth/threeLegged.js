'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { AUTHORIZE_ENDPOINT } = require('../config');
const { requestToken } = require('./oauth');
const { createCallbackServer } = require('./callbackServer');
const { ApsError } = require('../errors');
const { bufferToBase64Url, randomHex, abortError } = require('../util');

function createPkcePair() {
  const verifier = bufferToBase64Url(crypto.randomBytes(48)); // 64 chars, within RFC 7636 limits
  const challenge = bufferToBase64Url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function buildAuthorizeUrl({ clientId, redirectUri, scopes, state, challenge, endpoint = AUTHORIZE_ENDPOINT }) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${endpoint}?${q.toString()}`;
}

/**
 * 3-legged OAuth (authorization code + PKCE) with a loopback redirect.
 * The refresh token lives in SecretStorage; the access token only in memory.
 */
class UserAuth extends EventEmitter {
  constructor({ secrets, getProfile, getSettings, fetchFn = fetch, openExternal, log, now = Date.now, endpoint }) {
    super();
    this.secrets = secrets;
    this.getProfile = getProfile;
    this.getSettings = getSettings;
    this.fetchFn = fetchFn;
    this.openExternal = openExternal;
    this.log = log;
    this.now = now;
    this.endpoint = endpoint;
    this._mem = new Map();
    this._inflight = new Map();
  }

  _key(profileId) {
    return `apsDevOps.refreshToken.${profileId}`;
  }

  _clientSecretFor(profile) {
    return this.getSettings().clientType === 'public' ? undefined : profile.clientSecret || undefined;
  }

  async _requireProfile() {
    const p = await this.getProfile();
    if (!p) {
      throw new ApsError('No APS credentials are configured.', {
        kind: 'no_credentials',
        hint: 'Run "APS: Add Credentials" first.',
      });
    }
    return p;
  }

  async hasSession() {
    const p = await this.getProfile();
    if (!p) return false;
    const mem = this._mem.get(p.id);
    if (mem && this.now() < mem.expiresAt) return true;
    return !!(await this.secrets.get(this._key(p.id)));
  }

  getRedirectUri() {
    return `http://localhost:${this.getSettings().callbackPort}/callback`;
  }

  async signIn({ signal, onStatus } = {}) {
    const profile = await this._requireProfile();
    const s = this.getSettings();
    const redirectUri = this.getRedirectUri();
    const { verifier, challenge } = createPkcePair();
    const state = randomHex(16);

    const server = createCallbackServer({ port: s.callbackPort, path: '/callback', state });
    const onAbort = () => server.cancel(abortError());
    if (signal) {
      if (signal.aborted) {
        server.close();
        throw abortError();
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      await server.listening;
      const url = buildAuthorizeUrl({
        clientId: profile.clientId,
        redirectUri,
        scopes: s.threeLeggedScopes,
        state,
        challenge,
        endpoint: this.endpoint,
      });
      if (onStatus) onStatus('Waiting for you to finish signing in in the browser...');
      const opened = await this.openExternal(url);
      if (opened === false && this.log) this.log.warn('The browser could not be opened automatically.');
      const code = await server.result;

      const t = await requestToken({
        fetchFn: this.fetchFn,
        clientId: profile.clientId,
        clientSecret: this._clientSecretFor(profile),
        params: { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier },
      });
      this._store(profile.id, t);
      if (t.refreshToken) await this.secrets.store(this._key(profile.id), t.refreshToken);
      this.emit('change');
      return { scopes: s.threeLeggedScopes, expiresAt: this._mem.get(profile.id).expiresAt };
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
      server.close();
    }
  }

  _store(profileId, t) {
    this._mem.set(profileId, { token: t.accessToken, expiresAt: this.now() + t.expiresIn * 1000 });
  }

  /** Forget the in-memory access token so the next call refreshes it (used after a 401). */
  dropAccessToken() {
    this._mem.clear();
  }

  async getAccessToken() {
    const profile = await this._requireProfile();
    const mem = this._mem.get(profile.id);
    if (mem && this.now() < mem.expiresAt - 60 * 1000) return mem.token;
    return this._refresh(profile);
  }

  _refresh(profile) {
    const running = this._inflight.get(profile.id);
    if (running) return running;
    const p = (async () => {
      try {
        const stored = await this.secrets.get(this._key(profile.id));
        if (!stored) {
          throw new ApsError('You are not signed in to Autodesk (3-legged).', {
            kind: 'not_signed_in',
            hint: 'Run "APS: Sign In (3-legged)". Hubs and project files need a signed-in user.',
          });
        }
        let t;
        try {
          t = await requestToken({
            fetchFn: this.fetchFn,
            clientId: profile.clientId,
            clientSecret: this._clientSecretFor(profile),
            params: { grant_type: 'refresh_token', refresh_token: stored, scope: this.getSettings().threeLeggedScopes.join(' ') },
          });
        } catch (e) {
          if (e instanceof ApsError && e.kind === 'session_expired') {
            await this.secrets.delete(this._key(profile.id));
            this._mem.delete(profile.id);
            this.emit('change');
          }
          throw e;
        }
        this._store(profile.id, t);
        if (t.refreshToken && t.refreshToken !== stored) await this.secrets.store(this._key(profile.id), t.refreshToken);
        this.emit('change');
        return t.accessToken;
      } finally {
        this._inflight.delete(profile.id);
      }
    })();
    this._inflight.set(profile.id, p);
    return p;
  }

  async signOut() {
    const p = await this.getProfile();
    if (!p) return;
    await this.secrets.delete(this._key(p.id));
    this._mem.delete(p.id);
    this.emit('change');
  }

  /** Remove stored session data of a profile that is being deleted. */
  async forget(profileId) {
    await this.secrets.delete(this._key(profileId));
    this._mem.delete(profileId);
  }

  getExpiry() {
    const entries = [...this._mem.values()];
    return entries.length ? Math.max(...entries.map((e) => e.expiresAt)) : undefined;
  }
}

module.exports = { UserAuth, createPkcePair, buildAuthorizeUrl };
