'use strict';

const { TOKEN_ENDPOINT } = require('../config');
const { ApsError, explainTokenFailure, extractMessage, extractCode, networkError } = require('../errors');
const { composeSignal } = require('../util');

/**
 * Call the APS v2 token endpoint.
 * - With a clientSecret the client authenticates with HTTP Basic (confidential client).
 * - Without one, client_id is sent in the body (public client, PKCE).
 */
async function requestToken({ fetchFn = fetch, endpoint = TOKEN_ENDPOINT, clientId, clientSecret, params, timeoutMs = 30000, signal }) {
  const body = new URLSearchParams(params);
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  };
  if (clientSecret) {
    headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
  } else {
    body.set('client_id', clientId);
  }

  let res;
  try {
    res = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: body.toString(),
      signal: composeSignal(signal, timeoutMs),
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw networkError(e);
  }

  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }

  if (!res.ok) {
    const message = extractMessage(json, text);
    const code = extractCode(json);
    if (params.grant_type === 'refresh_token' && res.status >= 400 && res.status < 500 && /grant|refresh|expired|revoked/i.test(`${code} ${message}`)) {
      throw new ApsError('Your Autodesk sign-in session expired.', {
        kind: 'session_expired',
        status: res.status,
        hint: 'Run "APS: Sign In (3-legged)" again.',
      });
    }
    throw explainTokenFailure({ status: res.status, message, code, clientId, clientSecret });
  }
  if (!json || typeof json.access_token !== 'string') {
    throw new ApsError('Autodesk returned an unexpected token response.', { kind: 'http', status: res.status });
  }
  return {
    accessToken: json.access_token,
    tokenType: json.token_type || 'Bearer',
    expiresIn: Number(json.expires_in) || 3600,
    refreshToken: json.refresh_token,
    scope: json.scope,
  };
}

module.exports = { requestToken };
