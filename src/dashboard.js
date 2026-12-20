'use strict';

const vscode = require('vscode');
const { escapeHtml, randomHex } = require('./util');

const ALLOWED = new Set(['testConnection', 'switchProfile', 'setRegion', 'selectScopes', 'signIn3Legged', 'signOut3Legged', 'editProfile', 'addProfile', 'showLog', 'resetTokens', 'copyCallbackUrl']);

const LOGO = `<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true"><path d="M32 6 54 19v26L32 58 10 45V19z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M10 19 32 32l22-13M32 32v26" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><circle cx="32" cy="32" r="5" fill="#FFB020"/></svg>`;

function render(svc, webview, nonce) {
  const p = svc.profiles.getActiveSync();
  const settings = svc.settings();
  const tokenEntries = p ? svc.tokens.entries().filter((e) => e.profileId === p.id) : [];
  const expiresAt = tokenEntries.length ? Math.min(...tokenEntries.map((e) => e.expiresAt)) : 0;
  const user = svc.userAuth.getExpiry();
  const t = svc.lastTest;
  const row = (k, v) => `<div class="row"><dt>${escapeHtml(k)}</dt><dd>${v}</dd></div>`;

  const services = t && t.ok
    ? t.services.map((s) => `<li class="${s.ok ? 'ok' : 'bad'}"><span class="dot"></span><strong>${escapeHtml(s.name)}</strong><span>${escapeHtml(s.note)}</span></li>`).join('')
    : '';
  const testBlock = !t
    ? '<p class="muted">No test yet. Run a test to verify your keys, scopes and API access.</p>'
    : t.ok
      ? `<p class="muted">Last test ${new Date(t.at).toLocaleTimeString()} - authenticated in ${t.authMs} ms (${escapeHtml(t.region)})</p><ul class="services">${services}</ul>`
      : `<p class="err"><strong>${escapeHtml(t.message)}</strong></p><p class="muted">${escapeHtml(t.hint || '')}</p>`;

  const chips = (list) => list.map((s) => `<code>${escapeHtml(s)}</code>`).join('');
  const body = !p
    ? `<section><h2>Welcome</h2><p>Add the Client ID and Client Secret of your own APS app. The secret is stored encrypted in your operating system keychain and never leaves this machine except to reach Autodesk.</p><button data-cmd="addProfile" class="primary">Add credentials</button></section>`
    : `<section><h2>Connection</h2><dl>
${row('Profile', escapeHtml(p.name))}
${row('Client ID', `<code>${escapeHtml(p.clientId.slice(0, 6))}...${escapeHtml(p.clientId.slice(-4))}</code>`)}
${row('Region', escapeHtml(p.region))}
${row('App token (2-legged)', expiresAt ? `<span id="exp" data-at="${expiresAt}"></span>` : '<span class="muted">not requested yet</span>')}
${row('User sign-in (3-legged)', user ? '<span class="okText">signed in</span>' : '<span class="muted">signed out</span>')}
</dl>
<div class="actions"><button data-cmd="testConnection" class="primary">Test connection</button><button data-cmd="switchProfile">Switch profile</button><button data-cmd="setRegion">Change region</button><button data-cmd="editProfile">Update credentials</button></div></section>
<section><h2>Connection test</h2>${testBlock}</section>
<section><h2>Scopes</h2><p class="muted">App token</p><div class="chips">${chips(settings.scopes)}</div><p class="muted">User token</p><div class="chips">${chips(settings.threeLeggedScopes)}</div>
<div class="actions"><button data-cmd="selectScopes">Select scopes</button></div></section>
<section><h2>User sign-in</h2><p class="muted">Hubs and project files need a signed-in Autodesk user. Register this callback URL in your APS app:</p><p><code>${escapeHtml(svc.userAuth.getRedirectUri())}</code></p>
<div class="actions">${user ? '<button data-cmd="signOut3Legged">Sign out</button>' : '<button data-cmd="signIn3Legged">Sign in</button>'}<button data-cmd="copyCallbackUrl">Copy callback URL</button><button data-cmd="resetTokens">Clear token cache</button><button data-cmd="showLog">Show log</button></div></section>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>APS DevOps Manager</title>
<style nonce="${nonce}">
:root{--accent:#38d0ff;--key:#ffb020;--good:#2dd4a7;--bad:#ff6b6b}
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);margin:0;padding:28px 32px 48px;max-width:760px}
header{display:flex;gap:16px;align-items:center;margin-bottom:28px;color:var(--accent)}
header h1{margin:0;font-size:1.5rem;font-weight:600;color:var(--vscode-foreground)}header p{margin:2px 0 0;color:var(--vscode-descriptionForeground)}
section{border-top:1px solid var(--vscode-widget-border,#444);padding:18px 0}
h2{font-size:1rem;margin:0 0 12px;font-weight:600}
dl{margin:0}.row{display:grid;grid-template-columns:190px 1fr;padding:5px 0}dt{color:var(--vscode-descriptionForeground)}dd{margin:0}
code{font-family:var(--vscode-editor-font-family);background:var(--vscode-textCodeBlock-background);padding:1px 6px;border-radius:3px;font-size:.9em}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 12px}.muted{color:var(--vscode-descriptionForeground);margin:6px 0}.err{color:var(--bad)}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
button{font:inherit;cursor:pointer;padding:6px 14px;border-radius:2px;border:1px solid var(--vscode-button-border,transparent);color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
button:hover{background:var(--vscode-button-secondaryHoverBackground)}button.primary{color:var(--vscode-button-foreground);background:var(--vscode-button-background)}button.primary:hover{background:var(--vscode-button-hoverBackground)}
button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
.services{list-style:none;padding:0;margin:8px 0 0}.services li{display:grid;grid-template-columns:14px 190px 1fr;align-items:center;gap:8px;padding:4px 0}
.dot{width:9px;height:9px;border-radius:50%;background:var(--good)}.bad .dot{background:var(--bad)}.okText{color:var(--good)}
@media (max-width:560px){.row{grid-template-columns:1fr}.services li{grid-template-columns:14px 1fr}.services li span:last-child{grid-column:2}}
</style></head><body>
<header>${LOGO}<div><h1>APS (Forge) DevOps Manager</h1><p>Buckets, translations, automation and webhooks for Autodesk Platform Services</p></div></header>
${body}
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
document.addEventListener('click', (e) => { const b = e.target.closest('button[data-cmd]'); if (b) vscode.postMessage({ command: b.dataset.cmd }); });
const exp = document.getElementById('exp');
function fmt(ms){ const s=Math.max(0,Math.floor(ms/1000)); const m=Math.floor(s/60); return m+'m '+String(s%60).padStart(2,'0')+'s'; }
function tick(){ if(!exp) return; const left = Number(exp.dataset.at) - Date.now(); exp.textContent = left>0 ? 'valid for '+fmt(left)+' (refreshes automatically)' : 'refreshing on next request'; }
tick(); setInterval(tick, 1000);
</script></body></html>`;
}

let current;

function show(svc) {
  if (current) {
    current.panel.reveal(vscode.ViewColumn.Active);
    current.update();
    return;
  }
  const panel = vscode.window.createWebviewPanel('apsDashboard', 'APS DevOps Manager', vscode.ViewColumn.Active, { enableScripts: true });
  const update = () => {
    panel.webview.html = render(svc, panel.webview, randomHex(16));
  };
  update();
  const listeners = [
    panel.webview.onDidReceiveMessage((m) => {
      if (m && typeof m.command === 'string' && ALLOWED.has(m.command)) vscode.commands.executeCommand(`apsDevOps.${m.command}`);
    }),
    { dispose: svc.onDidRefresh(update) },
  ];
  current = { panel, update };
  panel.onDidDispose(() => {
    current = undefined;
    listeners.forEach((l) => l.dispose());
  });
}

function register(svc, reg) {
  reg('openDashboard', () => show(svc));
}

module.exports = { register, render };
