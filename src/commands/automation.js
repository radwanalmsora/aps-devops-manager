'use strict';

const vscode = require('vscode');
const { ApsError } = require('../errors');
const { workItemTemplate } = require('../api/designAutomation');
const { safeJson } = require('../util');
const { withProgress, showJson, showText, copy } = require('./helpers');

async function pickActivity(svc) {
  const ids = await svc.da.listActivities();
  if (!ids.length) {
    throw new ApsError('No Design Automation activities were found for this app.', {
      kind: 'validation',
      hint: 'Create an activity first (it needs an app nickname, an AppBundle and an Activity).',
    });
  }
  const pick = await vscode.window.showQuickPick(ids.map((id) => ({ label: id })), { title: 'Choose an activity', ignoreFocusOut: true });
  return pick && pick.label;
}

function remember(svc, w, activityId) {
  const existing = svc.workItems.find((x) => x.id === w.id);
  if (existing) {
    existing.status = w.status;
    return;
  }
  svc.workItems.unshift({ id: w.id, activityId, status: w.status, createdAt: Date.now() });
  if (svc.workItems.length > 50) svc.workItems.length = 50;
}

async function track(svc, id, activityId) {
  const w = await withProgress(`Work item ${id}`, ({ progress, signal }) =>
    svc.da.waitForWorkItem(id, {
      signal,
      onProgress: (x) => {
        remember(svc, x, activityId);
        svc.views.automation.refresh();
        progress.report({ message: x.status });
      },
    })
  );
  remember(svc, w, activityId);
  svc.views.automation.refresh();
  const buttons = ['Show Details'];
  if (w.reportUrl) buttons.unshift('Show Report');
  const show = w.status === 'success' ? vscode.window.showInformationMessage : vscode.window.showErrorMessage;
  const choice = await show(`Work item finished with status "${w.status}".`, ...buttons);
  if (choice === 'Show Details') await showJson(w);
  if (choice === 'Show Report') await showReport(w.reportUrl);
}

async function showReport(url) {
  const res = await fetch(url);
  if (!res.ok) throw new ApsError(`The report could not be downloaded (${res.status}). The signed link may have expired.`, { kind: 'http', status: res.status });
  await showText(await res.text(), 'log');
}

async function runWorkItem(svc, node) {
  const activityId = node && node.kind === 'activity' ? node.resourceId : await pickActivity(svc);
  if (!activityId) return;
  const details = await withProgress('Reading the activity definition...', () => svc.da.getDetails('activity', activityId), { cancellable: false });
  const doc = await vscode.workspace.openTextDocument({ language: 'json', content: safeJson(workItemTemplate(activityId, details)) });
  await vscode.window.showTextDocument(doc, { preview: false });
  const choice = await vscode.window.showInformationMessage(
    'Fill in the "url" of every argument (signed OSS URLs for files, or inline JSON), then submit.',
    'Submit Work Item'
  );
  if (choice === 'Submit Work Item') await submit(svc);
}

async function submit(svc) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) throw new ApsError('Open the work item JSON in the editor first.', { kind: 'validation' });
  let body;
  try {
    body = JSON.parse(editor.document.getText());
  } catch (e) {
    throw new ApsError(`The work item is not valid JSON: ${e.message}`, { kind: 'validation' });
  }
  if (!body || typeof body.activityId !== 'string' || !body.activityId) {
    throw new ApsError('The work item needs an "activityId" (owner.activity+alias).', { kind: 'validation' });
  }
  if (!body.arguments || typeof body.arguments !== 'object') {
    throw new ApsError('The work item needs an "arguments" object.', { kind: 'validation' });
  }
  for (const [name, arg] of Object.entries(body.arguments)) {
    if (arg && typeof arg === 'object' && 'url' in arg && !String(arg.url).trim()) {
      throw new ApsError(`Argument "${name}" has an empty "url".`, { kind: 'validation', hint: 'Remove the argument if it is optional, or fill in its URL.' });
    }
  }
  const created = await withProgress('Submitting work item...', () => svc.da.createWorkItem(body), { cancellable: false });
  if (!created || !created.id) throw new ApsError('Autodesk did not return a work item id.', { kind: 'http' });
  remember(svc, created, body.activityId);
  svc.views.automation.refresh();
  await track(svc, created.id, body.activityId);
}

function register(svc, reg) {
  reg('refreshAutomation', () => svc.views.automation.refresh());
  reg('showDaJson', async (n) => {
    if (!n || !n.resourceId) return;
    await showJson(await withProgress('Loading...', () => svc.da.getDetails(n.kind, n.resourceId), { cancellable: false }));
  });
  reg('runWorkItem', (n) => runWorkItem(svc, n));
  reg('submitWorkItem', () => submit(svc));
  reg('workItemStatus', async (n) => {
    if (!n || !n.resourceId) return;
    const w = await svc.da.getWorkItem(n.resourceId);
    const rec = svc.workItems.find((x) => x.id === n.resourceId);
    remember(svc, w, rec ? rec.activityId : '');
    svc.views.automation.refresh();
    const choice = await vscode.window.showInformationMessage(`Work item status: ${w.status}`, 'Show Details', ...(w.reportUrl ? ['Show Report'] : []));
    if (choice === 'Show Details') await showJson(w);
    if (choice === 'Show Report') await showReport(w.reportUrl);
  });
  reg('cancelWorkItem', async (n) => {
    if (!n || !n.resourceId) return;
    await svc.da.cancelWorkItem(n.resourceId);
    vscode.window.showInformationMessage('Cancel requested.');
  });
  reg('copyDaId', (n) => n && n.resourceId && copy(n.resourceId, 'Id copied'));
}

module.exports = { register };
