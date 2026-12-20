'use strict';

const { APS_HOST } = require('./config');

class ApsError extends Error {
  constructor(message, o = {}) {
    super(message);
    this.name = 'ApsError';
    this.kind = o.kind || 'unknown';
    this.status = o.status;
    this.code = o.code;
    this.hint = o.hint;
    this.url = o.url;
  }

  /** Message plus remediation hint, ready for a notification. */
  get userMessage() {
    return this.hint ? `${this.message}\n${this.hint}` : this.message;
  }
}

function extractMessage(json, text) {
  if (json && typeof json === 'object') {
    const direct = json.developerMessage || json.error_description || json.reason || json.message || json.detail || json.userMessage || json.diagnostic;
    if (typeof direct === 'string' && direct) return direct;
    if (Array.isArray(json.errors) && json.errors.length) {
      const e = json.errors[0];
      if (typeof e === 'string') return e;
      return e.detail || e.title || e.message || JSON.stringify(e);
    }
    if (typeof json.error === 'string') return json.error;
    if (json.error && typeof json.error === 'object') return json.error.message || JSON.stringify(json.error);
  }
  const t = (text || '').trim();
  return t ? t.slice(0, 300) : '';
}

function extractCode(json) {
  if (!json || typeof json !== 'object') return undefined;
  const c = json.errorCode || json.code || (typeof json.error === 'string' ? json.error : undefined);
  return typeof c === 'string' ? c : undefined;
}

/** Soft checks on pasted credentials. Returns human readable warnings (may be empty). */
function validateCredentialFormat(clientId, clientSecret) {
  const warnings = [];
  const id = clientId || '';
  const secret = clientSecret || '';
  if (/\s/.test(id)) warnings.push('The Client ID contains spaces or line breaks (a copy/paste artefact).');
  if (secret && /\s/.test(secret)) warnings.push('The Client Secret contains spaces or line breaks (a copy/paste artefact).');
  if (/^["'`]|["'`]$/.test(id)) warnings.push('The Client ID is wrapped in quotes.');
  if (/^["'`]|["'`]$/.test(secret)) warnings.push('The Client Secret is wrapped in quotes.');
  if (id && secret && id === secret) warnings.push('The Client ID and Client Secret are identical.');
  if (id && secret && id.length < secret.length) {
    warnings.push('The Client ID is shorter than the Client Secret. They may be swapped (the Client ID is usually the longer value).');
  }
  return warnings;
}

/** Translate a failed token request into a message that says what to fix. */
function explainTokenFailure({ status, message, code, clientId, clientSecret }) {
  const hay = `${code || ''} ${message || ''}`.toLowerCase();
  const base = { status, code };
  const formatWarnings = validateCredentialFormat(clientId, clientSecret);
  const formatHint = formatWarnings.length ? ` Also: ${formatWarnings.join(' ')}` : '';

  if (/scope/.test(hay)) {
    return new ApsError(`One or more requested scopes were refused by Autodesk. ${message || ''}`.trim(), {
      ...base,
      kind: 'scope',
      hint: 'Run "APS: Select Scopes" and keep only the scopes your app needs (and make sure the matching APIs are enabled for the app).',
    });
  }
  if (/client[_ ]?id/.test(hay) && /(invalid|not found|unknown|does not exist|no such|missing|incorrect)/.test(hay)) {
    return new ApsError('The Client ID is not recognised by Autodesk.', {
      ...base,
      kind: 'client_id',
      hint: `Copy the Client ID again from aps.autodesk.com > Applications > your app > Settings.${formatHint}`,
    });
  }
  if (/secret/.test(hay)) {
    return new ApsError('The Client Secret is wrong or has been regenerated.', {
      ...base,
      kind: 'client_secret',
      hint: `Copy the Client Secret again from your app settings (regenerating it invalidates the old one).${formatHint}`,
    });
  }
  if (status === 401 || /invalid_client|unauthor|authentication failed|credentials/.test(hay)) {
    return new ApsError('Autodesk rejected the credentials: the Client ID or the Client Secret is incorrect.', {
      ...base,
      kind: 'credentials',
      hint: `Autodesk does not say which of the two is wrong. Check both values in your app settings; the secret may also have been regenerated.${formatHint}`,
    });
  }
  if (status === 403) {
    return new ApsError(`Autodesk refused the request (403). ${message || ''}`.trim(), {
      ...base,
      kind: 'forbidden',
      hint: 'In your app settings, make sure the APIs you need (Data Management, Model Derivative, Design Automation, Webhooks) are enabled.',
    });
  }
  if (status === 429) {
    return new ApsError('Autodesk is rate limiting token requests (429).', {
      ...base,
      kind: 'rate_limited',
      hint: 'Wait a minute and retry.',
    });
  }
  if (status >= 500) {
    return new ApsError(`Autodesk authentication service error (${status}).`, {
      ...base,
      kind: 'server',
      hint: 'This is on Autodesk\'s side. Retry shortly or check the APS status page.',
    });
  }
  return new ApsError(`Token request failed (${status}). ${message || ''}`.trim(), { ...base, kind: 'http' });
}

function networkError(e) {
  if (e instanceof ApsError) return e;
  const cause = e && e.cause;
  const code = (cause && cause.code) || (e && e.code);
  const name = e && e.name;
  if (name === 'TimeoutError') {
    return new ApsError('The request to Autodesk timed out.', {
      kind: 'timeout',
      hint: 'Check your connection (or proxy) and try again.',
    });
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new ApsError('Cannot resolve developer.api.autodesk.com.', {
      kind: 'network',
      code,
      hint: 'Check your internet connection or DNS settings.',
    });
  }
  if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) {
    return new ApsError('Cannot reach the Autodesk servers.', {
      kind: 'network',
      code,
      hint: 'A firewall or proxy may be blocking https://developer.api.autodesk.com.',
    });
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(String(code || ''))) {
    return new ApsError('TLS certificate error while contacting Autodesk.', {
      kind: 'network',
      code,
      hint: 'A corporate proxy may be intercepting HTTPS. Ask IT for the root certificate and set NODE_EXTRA_CA_CERTS.',
    });
  }
  return new ApsError(`Network error: ${(e && e.message) || String(e)}`, { kind: 'network', code });
}

async function errorFromResponse(res, ctx = {}) {
  let text = '';
  try {
    text = await res.text();
  } catch {
    /* ignore */
  }
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  const detail = extractMessage(json, text);
  const code = extractCode(json);
  const status = res.status;
  const base = { status, code, url: ctx.url ? String(ctx.url).replace(APS_HOST, '') : undefined };
  const withDetail = (m) => (detail ? `${m} ${detail}` : m);

  if (status === 401) {
    return new ApsError(withDetail('Autodesk rejected the access token (401).'), {
      ...base,
      kind: 'unauthorized',
      hint: 'Run "APS: Test Connection". For Hubs, sign in again with "APS: Sign In (3-legged)".',
    });
  }
  if (status === 403) {
    return new ApsError(withDetail('Access denied (403).'), {
      ...base,
      kind: 'forbidden',
      hint: 'The API may not be enabled for your app, a scope may be missing, or (for Hubs/ACC) your app is not provisioned on that account.',
    });
  }
  if (status === 404) return new ApsError(withDetail('Not found (404).'), { ...base, kind: 'not_found' });
  if (status === 409) {
    return new ApsError(withDetail('Conflict (409).'), {
      ...base,
      kind: 'conflict',
      hint: 'The resource already exists. Bucket keys are unique across all APS users, so pick a more specific key.',
    });
  }
  if (status === 429) {
    return new ApsError(withDetail('Rate limit reached (429).'), {
      ...base,
      kind: 'rate_limited',
      hint: 'Autodesk throttles per app. Wait a moment and retry.',
    });
  }
  if (status >= 500) {
    return new ApsError(withDetail(`Autodesk service error (${status}).`), { ...base, kind: 'server', hint: 'Retry shortly.' });
  }
  return new ApsError(withDetail(`Request failed (${status}).`), { ...base, kind: 'http' });
}

module.exports = {
  ApsError,
  validateCredentialFormat,
  explainTokenFailure,
  networkError,
  errorFromResponse,
  extractMessage,
  extractCode,
};
