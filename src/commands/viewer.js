'use strict';

const vscode = require('vscode');
const { REGIONS } = require('../config');
const { ApsError } = require('../errors');
const { escapeHtml, randomHex } = require('../util');

const VIEWER_SCOPES = ['viewables:read'];

function viewerHtml({ nonce, cspSource, urn, label, env, api }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' 'unsafe-eval' 'wasm-unsafe-eval' https://developer.api.autodesk.com blob:; worker-src blob: https://developer.api.autodesk.com; child-src blob:; style-src 'unsafe-inline' https://developer.api.autodesk.com ${cspSource}; img-src https: data: blob:; font-src https: data:; connect-src https: wss: data: blob:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(label)}</title>
<link rel="stylesheet" href="https://developer.api.autodesk.com/modelderivative/v2/viewers/7.*/style.min.css" type="text/css">
<style>html,body,#viewer{margin:0;padding:0;width:100%;height:100%;overflow:hidden}#msg{position:absolute;inset:0;display:grid;place-items:center;font-family:var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ccc);padding:24px;text-align:center}</style>
</head><body>
<div id="viewer"></div><div id="msg">Loading viewer...</div>
<script nonce="${nonce}" src="https://developer.api.autodesk.com/modelderivative/v2/viewers/7.*/viewer3D.min.js"></script>
<script nonce="${nonce}">
(function(){
  const vscode = acquireVsCodeApi();
  const msg = document.getElementById('msg');
  const pending = new Map();
  let seq = 0;
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m && m.type === 'token' && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  function requestToken() {
    return new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); vscode.postMessage({ type: 'getToken', id }); });
  }
  function fail(text) { msg.style.display = 'grid'; msg.textContent = text; vscode.postMessage({ type: 'error', text }); }
  if (typeof Autodesk === 'undefined') { fail('The Autodesk Viewer script could not be loaded. Check your internet connection.'); return; }
  const options = {
    env: ${JSON.stringify(env)},
    api: ${JSON.stringify(api)},
    getAccessToken: function (done) {
      requestToken().then(function (t) { if (t.error) { fail(t.error); return; } done(t.token, t.expires); });
    }
  };
  Autodesk.Viewing.Initializer(options, function () {
    const viewer = new Autodesk.Viewing.GuiViewer3D(document.getElementById('viewer'));
    viewer.start();
    Autodesk.Viewing.Document.load('urn:' + ${JSON.stringify(urn)}, function (doc) {
      const node = doc.getRoot().getDefaultGeometry();
      viewer.loadDocumentNode(doc, node).then(function () { msg.style.display = 'none'; }).catch(function (err) { fail('Could not load the model: ' + (err && err.message || err)); });
    }, function (code, message) { fail('Viewer error ' + code + ': ' + message); });
  });
})();
</script></body></html>`;
}

async function openViewer(svc, { urn, label, auth }) {
  const manifest = await svc.md.getManifest(urn, { auth });
  if (!manifest || (manifest.status !== 'success' && manifest.status !== 'inprogress')) {
    throw new ApsError(`Nothing to view yet: the translation status is "${manifest && manifest.status}".`, { kind: 'validation', hint: 'Translate the file to SVF2 or SVF first.' });
  }
  const derivatives = manifest.derivatives || [];
  const hasSvf2 = derivatives.some((d) => d.outputType === 'svf2');
  const hasSvf = derivatives.some((d) => d.outputType === 'svf');
  if (!hasSvf2 && !hasSvf) {
    throw new ApsError('This file has no viewable output (SVF or SVF2).', { kind: 'validation', hint: 'Run "APS: Translate" and choose SVF2.' });
  }
  const region = REGIONS[svc.getRegion()] || REGIONS.US;
  const env = hasSvf2 ? 'AutodeskProduction2' : 'AutodeskProduction';
  const api = hasSvf2 ? `streamingV2${region.viewerApiSuffix}` : `derivativeV2${region.viewerApiSuffix}`;

  const panel = vscode.window.createWebviewPanel('apsViewer', `Viewer: ${label}`, vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  const nonce = randomHex(16);
  panel.webview.html = viewerHtml({ nonce, cspSource: panel.webview.cspSource, urn, label, env, api });

  panel.webview.onDidReceiveMessage(async (m) => {
    if (!m) return;
    if (m.type === 'error') {
      svc.log.warn(`Viewer: ${m.text}`);
      return;
    }
    if (m.type !== 'getToken') return;
    try {
      let token;
      let expires = 1500;
      if (auth === 'user') {
        token = await svc.userAuth.getAccessToken();
        const exp = svc.userAuth.getExpiry();
        if (exp) expires = Math.max(60, Math.floor((exp - Date.now()) / 1000));
      } else {
        // The browser only ever receives a read-only "viewables:read" token.
        token = await svc.tokens.getToken(VIEWER_SCOPES);
        const entry = svc.tokens.entries().find((e) => e.scopes.length === 1 && e.scopes[0] === VIEWER_SCOPES[0]);
        if (entry) expires = Math.max(60, Math.floor((entry.expiresAt - Date.now()) / 1000));
      }
      panel.webview.postMessage({ type: 'token', id: m.id, token, expires });
    } catch (e) {
      panel.webview.postMessage({ type: 'token', id: m.id, error: (e && e.message) || 'Could not get a token' });
    }
  });
}

module.exports = { openViewer, viewerHtml };
