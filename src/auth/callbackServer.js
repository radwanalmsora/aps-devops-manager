'use strict';

const http = require('http');
const { ApsError } = require('../errors');
const { escapeHtml } = require('../util');

function page(title, message, ok) {
  const color = ok ? '#2dd4a7' : '#ff6b6b';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1d3a;color:#e8f0ff;font-family:system-ui,Segoe UI,Roboto,sans-serif}
main{max-width:460px;padding:40px;border:1px solid #23447a;border-radius:14px;background:#10264b}
h1{margin:0 0 12px;font-size:22px;color:${color}}p{margin:0;line-height:1.55;color:#b9c9e8}</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`;
}

/**
 * One-shot loopback HTTP server that receives the OAuth redirect.
 * Listens on 127.0.0.1 (and ::1 when available) only, validates `state`.
 */
function createCallbackServer({ port, path = '/callback', state, timeoutMs = 5 * 60 * 1000 }) {
  let settled = false;
  let resolveResult;
  let rejectResult;
  const result = new Promise((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  // Avoid unhandled-rejection noise if nobody is awaiting yet.
  result.catch(() => {});

  const servers = [];
  let timer;

  const finish = (fn, value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    fn(value);
    setTimeout(close, 300);
  };

  const handler = (req, res) => {
    let url;
    try {
      url = new URL(req.url, `http://localhost:${port}`);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (url.pathname !== path) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const send = (status, title, message, ok) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(page(title, message, ok));
    };
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const gotState = url.searchParams.get('state');

    if (error) {
      const desc = url.searchParams.get('error_description') || error;
      send(400, 'Sign-in failed', desc, false);
      finish(rejectResult, new ApsError(`Autodesk sign-in failed: ${desc}`, { kind: 'oauth', code: error }));
      return;
    }
    if (!gotState || gotState !== state) {
      send(400, 'Sign-in rejected', 'The state value did not match. Start the sign-in again from VS Code.', false);
      finish(rejectResult, new ApsError('The OAuth state value did not match (possible forged redirect).', { kind: 'oauth' }));
      return;
    }
    if (!code) {
      send(400, 'Sign-in failed', 'No authorization code was returned.', false);
      finish(rejectResult, new ApsError('Autodesk did not return an authorization code.', { kind: 'oauth' }));
      return;
    }
    send(200, 'Signed in', 'You can close this tab and return to VS Code.', true);
    finish(resolveResult, code);
  };

  function close() {
    for (const s of servers) {
      try {
        s.close();
        if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
      } catch {
        /* ignore */
      }
    }
  }

  const listening = new Promise((resolve, reject) => {
    const primary = http.createServer(handler);
    servers.push(primary);
    primary.once('error', (e) => {
      if (e && e.code === 'EADDRINUSE') {
        reject(
          new ApsError(`Port ${port} is already in use, so the sign-in redirect cannot be received.`, {
            kind: 'port_in_use',
            hint: 'Change "apsDevOps.oauth.callbackPort" in Settings (and register the new callback URL in your APS app).',
          })
        );
      } else {
        reject(new ApsError(`Could not start the local sign-in listener: ${e && e.message}`, { kind: 'oauth' }));
      }
    });
    primary.listen(port, '127.0.0.1', () => {
      // Best effort IPv6 loopback, because "localhost" may resolve to ::1.
      const v6 = http.createServer(handler);
      v6.once('error', () => {});
      v6.listen(port, '::1', () => {});
      servers.push(v6);
      timer = setTimeout(() => finish(rejectResult, new ApsError('Sign-in timed out after 5 minutes.', { kind: 'timeout' })), timeoutMs);
      if (timer.unref) timer.unref();
      resolve();
    });
  });

  return {
    listening,
    result,
    cancel: (err) => finish(rejectResult, err),
    close: () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
      }
      close();
    },
  };
}

module.exports = { createCallbackServer };
