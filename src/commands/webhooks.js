'use strict';

const vscode = require('vscode');
const { WEBHOOK_SYSTEMS } = require('../config');
const { ApsError } = require('../errors');
const { validateHttpsUrl, randomHex } = require('../util');
const { ask, withProgress, confirm, showJson, copy } = require('./helpers');

async function create(svc, presetFolder) {
  let system;
  let scopeValue;
  if (presetFolder && presetFolder.folderId) {
    system = 'data';
    scopeValue = presetFolder.folderId;
  } else {
    const s = await vscode.window.showQuickPick(
      Object.entries(WEBHOOK_SYSTEMS).map(([id, v]) => ({ label: v.label, description: id, id })),
      { title: 'Webhook system', ignoreFocusOut: true }
    );
    if (!s) return;
    system = s.id;
  }
  const def = WEBHOOK_SYSTEMS[system];
  const ev = await vscode.window.showQuickPick(def.events.map((e) => ({ label: e })), { title: `Event (${def.label})`, ignoreFocusOut: true });
  if (!ev) return;
  const callbackUrl = await ask({
    title: 'Callback URL',
    prompt: 'Public HTTPS URL that will receive the POST from Autodesk',
    placeHolder: 'https://example.com/aps/webhook',
    validateInput: (v) => validateHttpsUrl(v.trim()),
  });
  if (callbackUrl === undefined) return;
  if (!scopeValue) {
    const fallback = def.scopeKey === 'workflow' ? svc.settings().workflowId || `aps-devops-${randomHex(4)}` : '';
    const v = await ask({
      title: `Scope: ${def.scopeKey}`,
      prompt: def.scopeHint,
      value: fallback,
      validateInput: (x) => (x.trim() ? undefined : 'Required'),
    });
    if (v === undefined) return;
    scopeValue = v.trim();
  }
  let filter;
  if (system === 'data') {
    const f = await ask({ title: 'Filter (optional)', prompt: 'JsonPath filter, e.g. $[?(@.ext==\'rvt\')]. Leave empty for none.' });
    if (f === undefined) return;
    filter = f.trim() || undefined;
  }
  await withProgress('Creating webhook...', () => svc.hooks.create({ system, event: ev.label, callbackUrl: callbackUrl.trim(), scope: { [def.scopeKey]: scopeValue }, filter }), { cancellable: false });
  svc.views.webhooks.refresh();
  const note = system === 'derivative' ? ` Pass "${scopeValue}" as misc.workflow in your translation jobs (set apsDevOps.translation.workflowId).` : '';
  vscode.window.showInformationMessage(`Webhook for ${ev.label} created.${note}`);
}

function ref(node) {
  if (!node || !node.ref || !node.ref.hookId) throw new ApsError('Select a webhook in the view first.', { kind: 'validation' });
  return node.ref;
}

function register(svc, reg) {
  reg('refreshWebhooks', () => svc.views.webhooks.refresh());
  reg('createWebhook', () => create(svc));
  reg('createWebhookForFolder', (n) => create(svc, n));
  reg('deleteWebhook', async (n) => {
    const r = ref(n);
    if (!(await confirm(`Delete the webhook for ${r.event}?`, 'Autodesk will stop sending events to this callback URL.'))) return;
    await withProgress('Deleting webhook...', () => svc.hooks.remove(r), { cancellable: false });
    svc.views.webhooks.refresh();
  });
  reg('deactivateWebhook', async (n) => {
    await svc.hooks.setStatus(ref(n), 'inactive');
    svc.views.webhooks.refresh();
  });
  reg('activateWebhook', async (n) => {
    await svc.hooks.setStatus(ref(n), 'active');
    svc.views.webhooks.refresh();
  });
  reg('showWebhookJson', (n) => n && n.hook && showJson(n.hook));
  reg('copyWebhookId', (n) => copy(ref(n).hookId, 'Webhook id copied'));
}

module.exports = { register };
