'use strict';

const vscode = require('vscode');
const { TRANSLATION_FORMATS } = require('../config');
const { ApsError } = require('../errors');
const { summarizeManifest } = require('../api/derivative');
const { objectUrn, toBase64Url } = require('../util');
const { ask, withProgress, confirm, showJson, copy } = require('./helpers');
const { openViewer } = require('./viewer');

/** Resolve a tree node (bucket object or Hubs file) to { urn, label, auth, isZip }. */
async function resolveTarget(svc, node) {
  if (!node) throw new ApsError('Select a file in the APS view first.', { kind: 'validation' });
  if (node.contextValue === 'aps.object' && node.bucketKey && node.objectKey) {
    return { urn: objectUrn(node.bucketKey, node.objectKey), label: node.objectKey, auth: 'app', isZip: /\.zip$/i.test(node.objectKey) };
  }
  if (node.contextValue === 'aps.hubItem') {
    const tip = await svc.dm.itemTip(node.projectId, node.itemId);
    if (!tip || !tip.id) throw new ApsError('Could not read the latest version of this file.', { kind: 'http' });
    return { urn: toBase64Url(tip.id), label: node.fileName, auth: 'user', isZip: false };
  }
  throw new ApsError('This item cannot be translated.', { kind: 'validation' });
}

async function monitor(svc, target) {
  const m = await withProgress(`Translating ${target.label}`, ({ progress, signal }) =>
    svc.md.waitForJob(target.urn, {
      auth: target.auth,
      signal,
      onProgress: (mf) => progress.report({ message: `${mf.status}${mf.progress ? ` - ${mf.progress}` : ''}` }),
    })
  );
  const sum = summarizeManifest(m);
  svc.views.storage.refresh();
  if (m.status === 'success') {
    const choice = await vscode.window.showInformationMessage(`"${target.label}" was translated successfully.`, 'Open Viewer', 'Show Manifest');
    if (choice === 'Open Viewer') await openViewer(svc, target);
    if (choice === 'Show Manifest') await showJson(m);
    return;
  }
  const firstError = sum.messages.find((x) => x.type === 'error') || sum.messages[0];
  const choice = await vscode.window.showErrorMessage(
    `Translation ${m.status}${firstError ? `: ${firstError.message}` : '.'}`,
    'Show Manifest'
  );
  if (choice === 'Show Manifest') await showJson(m);
}

async function startAndMonitor(svc, target, { format, rootFilename, force }) {
  const job = await withProgress('Starting translation...', ({ signal }) => svc.md.startJob(target.urn, { format: format.id, rootFilename, force, auth: target.auth, signal }), { cancellable: false });
  if (job && job.result === 'success' && !force) {
    const choice = await vscode.window.showInformationMessage(`"${target.label}" is already translated to ${format.label}.`, 'Open Viewer', 'Force Re-translate', 'Show Manifest');
    if (choice === 'Open Viewer') await openViewer(svc, target);
    else if (choice === 'Force Re-translate') await startAndMonitor(svc, target, { format, rootFilename, force: true });
    else if (choice === 'Show Manifest') await showJson(await svc.md.getManifest(target.urn, { auth: target.auth }));
    return;
  }
  await monitor(svc, target);
}

async function translate(svc, node) {
  const target = await resolveTarget(svc, node);
  const def = svc.settings().defaultFormat;
  const pick = await vscode.window.showQuickPick(
    TRANSLATION_FORMATS.map((f) => ({ label: f.label, description: f.id === def ? 'default' : '', detail: f.detail, format: f })),
    { title: `Translate ${target.label}`, placeHolder: 'Choose the output format', ignoreFocusOut: true }
  );
  if (!pick) return;
  let rootFilename;
  if (target.isZip) {
    const r = await ask({ title: 'ZIP file detected', prompt: 'Name of the main design file inside the ZIP (e.g. assembly.iam)', validateInput: (v) => (v.trim() ? undefined : 'Required for ZIP files') });
    if (r === undefined) return;
    rootFilename = r.trim();
  }
  await startAndMonitor(svc, target, { format: pick.format, rootFilename, force: false });
}

function register(svc, reg) {
  reg('translateObject', (n) => translate(svc, n));
  reg('translateHubItem', (n) => translate(svc, n));
  reg('checkManifest', async (n) => {
    const t = await resolveTarget(svc, n);
    const m = await withProgress('Reading manifest...', ({ signal }) => svc.md.getManifest(t.urn, { auth: t.auth, signal }), { cancellable: false });
    const s = summarizeManifest(m);
    vscode.window.setStatusBarMessage(`${t.label}: ${s.status} ${s.progress || ''}`, 6000);
    await showJson(m);
  });
  reg('deleteManifest', async (n) => {
    const t = await resolveTarget(svc, n);
    if (!(await confirm(`Delete the translation of "${t.label}"?`, 'The derivative files are removed. The source file is not touched.'))) return;
    await withProgress('Deleting manifest...', () => svc.md.deleteManifest(t.urn, { auth: t.auth }), { cancellable: false });
    vscode.window.showInformationMessage('Translation deleted.');
  });
  reg('openViewer', async (n) => openViewer(svc, await resolveTarget(svc, n)));
  reg('copyHubItemUrn', async (n) => {
    const t = await resolveTarget(svc, n);
    await copy(t.urn, 'Base64 version URN copied');
  });
  reg('copyHubItemId', (n) => n && n.itemId && copy(n.itemId, 'Item id copied'));
  reg('copyFolderUrn', (n) => n && n.folderId && copy(n.folderId, 'Folder URN copied'));
  reg('refreshHubs', () => svc.views.hubs.refresh());
}

module.exports = { register };
