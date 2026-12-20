'use strict';

const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { BUCKET_POLICIES } = require('../config');
const { ApsError } = require('../errors');
const { objectUrn, formatBytes, validateBucketKey } = require('../util');
const { ask, withProgress, confirm, copy } = require('./helpers');

async function pickBucket(svc) {
  const buckets = await svc.oss.listBuckets();
  if (!buckets.length) {
    throw new ApsError('There are no buckets in this region yet.', { kind: 'validation', hint: 'Run "APS: Create Bucket" first.' });
  }
  const pick = await vscode.window.showQuickPick(
    buckets.map((b) => ({ label: b.bucketKey, description: b.policyKey })),
    { title: 'Choose a bucket', ignoreFocusOut: true }
  );
  return pick && pick.label;
}

async function createBucket(svc) {
  const key = await ask({
    title: 'Create bucket',
    prompt: 'Bucket key (globally unique across APS, lowercase)',
    placeHolder: 'my-company-models-2026',
    validateInput: (v) => validateBucketKey(v.trim()),
  });
  if (key === undefined) return;
  const policy = await vscode.window.showQuickPick(
    BUCKET_POLICIES.map((p) => ({ label: p.label, detail: p.detail })),
    { title: 'Retention policy', ignoreFocusOut: true }
  );
  if (!policy) return;
  await withProgress('Creating bucket...', () => svc.oss.createBucket(key.trim(), policy.label), { cancellable: false });
  svc.views.storage.refresh();
  vscode.window.showInformationMessage(`Bucket "${key.trim()}" created in ${svc.getRegion()}.`);
}

async function deleteBucket(svc, node) {
  if (!node || !node.bucketKey) return;
  if (!(await confirm(`Delete bucket "${node.bucketKey}"?`, 'All objects inside are lost. This cannot be undone.'))) return;
  await withProgress('Deleting bucket...', () => svc.oss.deleteBucket(node.bucketKey), { cancellable: false });
  svc.views.storage.refresh();
}

async function upload(svc, arg, extra) {
  let files = [];
  if (arg instanceof vscode.Uri) {
    files = Array.isArray(extra) && extra.length ? extra.filter((u) => u instanceof vscode.Uri) : [arg];
  } else {
    const picked = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: 'Upload to APS', title: 'Choose files to upload' });
    if (!picked || !picked.length) return;
    files = picked;
  }
  files = files.filter((u) => u.scheme === 'file');
  if (!files.length) return;

  const bucketKey = arg && arg.contextValue === 'aps.bucket' ? arg.bucketKey : await pickBucket(svc);
  if (!bucketKey) return;

  let names = files.map((u) => path.basename(u.fsPath));
  if (files.length === 1) {
    const n = await ask({ title: 'Object key', prompt: 'Name of the object inside the bucket', value: names[0], validateInput: (v) => (v.trim() ? undefined : 'Required') });
    if (n === undefined) return;
    names = [n.trim()];
  }

  const done = [];
  await withProgress(`Uploading to ${bucketKey}`, async ({ progress, signal }) => {
    for (let i = 0; i < files.length; i++) {
      await svc.oss.upload(bucketKey, names[i], files[i].fsPath, {
        signal,
        onProgress: (d, t) => progress.report({ message: `${names[i]} (${i + 1}/${files.length}) ${t ? Math.floor((d / t) * 100) : 100}%` }),
      });
      done.push(names[i]);
    }
  });
  svc.views.storage.refresh();
  const msg = done.length === 1 ? `Uploaded "${done[0]}" to ${bucketKey}.` : `Uploaded ${done.length} files to ${bucketKey}.`;
  const choice = await vscode.window.showInformationMessage(msg, ...(done.length === 1 ? ['Translate'] : []));
  if (choice === 'Translate') vscode.commands.executeCommand('apsDevOps.translateObject', { bucketKey, objectKey: done[0], contextValue: 'aps.object' });
}

async function download(svc, node) {
  if (!node || !node.objectKey) return;
  const base = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0] ? vscode.workspace.workspaceFolders[0].uri.fsPath : os.homedir();
  const dest = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(base, path.posix.basename(node.objectKey))), saveLabel: 'Download' });
  if (!dest) return;
  const res = await withProgress(`Downloading ${node.objectKey}`, ({ progress, signal }) => {
    let last = 0;
    return svc.oss.download(node.bucketKey, node.objectKey, dest.fsPath, {
      signal,
      onProgress: (r, t) => {
        const pct = t ? Math.floor((r / t) * 100) : 0;
        if (pct > last) {
          progress.report({ message: `${pct}%`, increment: pct - last });
          last = pct;
        }
      },
    });
  });
  const choice = await vscode.window.showInformationMessage(`Downloaded ${formatBytes(res.bytes)} to ${dest.fsPath}`, 'Open');
  if (choice === 'Open') vscode.commands.executeCommand('vscode.open', dest);
}

async function deleteObject(svc, node) {
  if (!node || !node.objectKey) return;
  if (!(await confirm(`Delete "${node.objectKey}"?`, `It will be removed from bucket ${node.bucketKey}.`))) return;
  await withProgress('Deleting object...', () => svc.oss.deleteObject(node.bucketKey, node.objectKey), { cancellable: false });
  svc.views.storage.refresh();
}

function register(svc, reg) {
  reg('refreshStorage', () => svc.views.storage.refresh());
  reg('createBucket', () => createBucket(svc));
  reg('deleteBucket', (n) => deleteBucket(svc, n));
  reg('uploadFile', (a, b) => upload(svc, a, b));
  reg('downloadObject', (n) => download(svc, n));
  reg('deleteObject', (n) => deleteObject(svc, n));
  reg('copyObjectKey', (n) => n && copy(n.objectKey, 'Object key copied'));
  reg('copyObjectUrn', (n) => n && copy(objectUrn(n.bucketKey, n.objectKey), 'Base64 URN copied'));
  reg('copyDownloadUrl', async (n) => {
    if (!n) return;
    const r = await svc.oss.getDownloadUrl(n.bucketKey, n.objectKey, 60);
    await copy(r.url, 'Signed download URL copied (valid for 60 minutes)');
  });
}

module.exports = { register };
