'use strict';

const vscode = require('vscode');
const { REGIONS, KNOWN_SCOPES } = require('../config');
const { ApsError, validateCredentialFormat } = require('../errors');
const { requestToken } = require('../auth/oauth');
const { objectUrn, formatDuration, toBase64Url } = require('../util');
const { ask, withProgress, copy } = require('./helpers');

const strip = (s) => String(s).trim().replace(/^["'`]+|["'`]+$/g, '');

async function pickProfile(svc, title = 'Select an APS profile') {
  const list = svc.profiles.list();
  if (!list.length) throw new ApsError('No profiles yet.', { kind: 'no_credentials', hint: 'Run "APS: Add Credentials".' });
  if (list.length === 1) return list[0];
  const active = svc.profiles.getActiveSync();
  const pick = await vscode.window.showQuickPick(
    list.map((p) => ({ label: p.name, description: `${p.region || svc.settings().defaultRegion}${active && active.id === p.id ? '  (active)' : ''}`, detail: `Client ID ${p.clientId.slice(0, 6)}...${p.clientId.slice(-4)}`, profile: p })),
    { title, ignoreFocusOut: true }
  );
  return pick && pick.profile;
}

async function pickRegion(svc, current) {
  const pick = await vscode.window.showQuickPick(
    Object.values(REGIONS).map((r) => ({ label: r.id, description: r.label, detail: r.description, picked: r.id === current })),
    { title: 'APS data region', placeHolder: 'Where should buckets, translations and work items live?', ignoreFocusOut: true }
  );
  return pick && pick.label;
}

/** Try the credentials against Autodesk. Returns true when saving should go ahead. */
async function verifyBeforeSave(svc, { clientId, clientSecret }) {
  const warnings = validateCredentialFormat(clientId, clientSecret);
  if (!clientSecret) return true;
  try {
    await withProgress(
      'Verifying credentials with Autodesk...',
      ({ signal }) =>
        requestToken({
          clientId,
          clientSecret,
          params: { grant_type: 'client_credentials', scope: svc.settings().scopes.join(' ') },
          signal,
        }),
      { cancellable: true }
    );
    vscode.window.setStatusBarMessage('APS credentials verified', 4000);
    return true;
  } catch (e) {
    if (e && e.name === 'AbortError') return false;
    const err = e instanceof ApsError ? e : new ApsError(e.message || String(e));
    const detail = [err.hint, warnings.length && warnings.join(' ')].filter(Boolean).join('\n\n');
    const choice = await vscode.window.showErrorMessage(err.message, { modal: true, detail }, 'Save Anyway');
    return choice === 'Save Anyway';
  }
}

async function collect(svc, existing) {
  const name = existing
    ? existing.name
    : await ask({ title: 'Add APS credentials (1/3)', prompt: 'Profile name', value: 'My APS app', validateInput: (v) => (v.trim() ? undefined : 'Enter a name') });
  if (name === undefined) return undefined;
  const clientId = await ask({
    title: `${existing ? 'Update' : 'Add'} APS credentials (2/3)`,
    prompt: 'Client ID of your APS app',
    value: existing ? existing.clientId : '',
    placeHolder: 'From aps.autodesk.com > Applications > your app',
    validateInput: (v) => (strip(v) ? undefined : 'The Client ID is required'),
  });
  if (clientId === undefined) return undefined;
  const secret = await ask({
    title: `${existing ? 'Update' : 'Add'} APS credentials (3/3)`,
    prompt: existing ? 'Client Secret (leave empty to keep the stored secret)' : 'Client Secret (leave empty for Single Page / Native apps: 3-legged only)',
    password: true,
    placeHolder: 'Stored encrypted in your OS keychain (VS Code SecretStorage)',
  });
  if (secret === undefined) return undefined;
  return { name: String(name).trim(), clientId: strip(clientId), clientSecret: strip(secret) };
}

async function addProfile(svc) {
  const c = await collect(svc, undefined);
  if (!c) return;
  const region = await pickRegion(svc, svc.settings().defaultRegion);
  if (!region) return;
  if (!(await verifyBeforeSave(svc, c))) return;
  svc.log.addSecret(c.clientSecret);
  await svc.profiles.add({ name: c.name, clientId: c.clientId, clientSecret: c.clientSecret, region });
  svc.tokens.invalidate();
  vscode.window.showInformationMessage(`APS profile "${c.name}" saved. Open the APS DevOps view to browse your buckets.`);
}

async function editProfile(svc) {
  const p = await pickProfile(svc, 'Update credentials of which profile?');
  if (!p) return;
  const c = await collect(svc, p);
  if (!c) return;
  const stored = await svc.profiles.getById(p.id, { withSecret: true });
  const toTest = { clientId: c.clientId, clientSecret: c.clientSecret || (stored && stored.clientSecret) || '' };
  if (!(await verifyBeforeSave(svc, toTest))) return;
  svc.log.addSecret(c.clientSecret);
  const patch = { clientId: c.clientId };
  if (c.clientSecret) patch.clientSecret = c.clientSecret;
  if (c.clientId !== p.clientId) await svc.userAuth.forget(p.id);
  await svc.profiles.update(p.id, patch);
  svc.tokens.invalidate();
  vscode.window.showInformationMessage('APS credentials updated.');
}

async function removeProfile(svc) {
  const p = await pickProfile(svc, 'Remove which profile?');
  if (!p) return;
  const choice = await vscode.window.showWarningMessage(`Remove the profile "${p.name}"?`, { modal: true, detail: 'The Client Secret and any saved sign-in are deleted from the OS keychain.' }, 'Remove');
  if (choice !== 'Remove') return;
  await svc.userAuth.forget(p.id);
  await svc.profiles.remove(p.id);
  svc.tokens.invalidate();
}

async function switchProfile(svc) {
  const list = svc.profiles.list();
  if (!list.length) return addProfile(svc);
  const p = await pickProfile(svc, 'Switch APS profile');
  if (!p) return;
  await svc.profiles.setActive(p.id);
  svc.tokens.invalidate();
  svc.userAuth.dropAccessToken();
}

async function setRegion(svc) {
  const active = svc.profiles.getActiveSync();
  if (!active) throw new ApsError('No profile yet.', { kind: 'no_credentials', hint: 'Run "APS: Add Credentials".' });
  const region = await pickRegion(svc, active.region);
  if (!region || region === active.region) return;
  await svc.profiles.setRegion(active.id, region);
}

async function selectScopes(svc) {
  const which = await vscode.window.showQuickPick(
    [
      { label: 'App token (2-legged)', detail: 'Buckets, Model Derivative, Design Automation, Webhooks', key: 'scopes' },
      { label: 'User token (3-legged)', detail: 'Hubs, projects and files of the signed-in user', key: 'threeLeggedScopes' },
    ],
    { title: 'Which scopes do you want to edit?', ignoreFocusOut: true }
  );
  if (!which) return;
  const current = svc.settings()[which.key];
  const known = new Map(KNOWN_SCOPES.map((s) => [s.id, s.detail]));
  const all = [...KNOWN_SCOPES.map((s) => s.id), ...current.filter((s) => !known.has(s))];
  const picks = await vscode.window.showQuickPick(
    all.map((id) => ({ label: id, detail: known.get(id) || 'Custom scope', picked: current.includes(id) })),
    { title: 'Scopes requested when generating tokens', canPickMany: true, ignoreFocusOut: true }
  );
  if (!picks) return;
  if (!picks.length) {
    vscode.window.showWarningMessage('Select at least one scope.');
    return;
  }
  await vscode.workspace.getConfiguration('apsDevOps').update(which.key, picks.map((p) => p.label), vscode.ConfigurationTarget.Global);
  svc.tokens.invalidate();
  svc.userAuth.dropAccessToken();
  vscode.window.showInformationMessage(`Scopes updated (${picks.length}). New tokens will use them.${which.key === 'threeLeggedScopes' ? ' Sign in again to apply them.' : ''}`);
}

const PROBE_URN = toBase64Url('urn:adsk.objects:os.object:aps-devops-manager-probe/probe.txt');

async function probeServices(svc) {
  const region = svc.getRegion();
  const probes = [
    { name: 'Object Storage (OSS)', run: () => svc.client.request('/oss/v2/buckets', { query: { region, limit: 1 }, retries: 0 }), okStatus: [] },
    { name: 'Model Derivative', run: () => svc.client.request(`${svc.md._base()}/designdata/${PROBE_URN}/manifest`, { retries: 0 }), okStatus: [400, 404] },
    { name: 'Design Automation', run: () => svc.client.request(`${svc.da._base()}/forgeapps/me`, { retries: 0 }), okStatus: [404] },
  ];
  const out = [];
  for (const p of probes) {
    try {
      await p.run();
      out.push({ name: p.name, ok: true, note: 'access granted' });
    } catch (e) {
      if (e instanceof ApsError && p.okStatus.includes(e.status)) {
        out.push({ name: p.name, ok: true, note: 'access granted' });
      } else if (e instanceof ApsError && (e.status === 401 || e.status === 403)) {
        out.push({ name: p.name, ok: false, note: `no access (${e.status}): enable this API for your app or add the missing scope` });
      } else {
        out.push({ name: p.name, ok: false, note: (e && e.message) || 'failed' });
      }
    }
  }
  return out;
}

async function testConnection(svc) {
  const p = await svc.profiles.getActive({ withSecret: true });
  if (!p) throw new ApsError('No profile yet.', { kind: 'no_credentials', hint: 'Run "APS: Add Credentials".' });
  const warnings = validateCredentialFormat(p.clientId, p.clientSecret);
  const result = await withProgress(
    'Testing the connection to Autodesk...',
    async () => {
      const t0 = Date.now();
      svc.tokens.invalidate();
      try {
        await svc.tokens.getToken(undefined, { force: true });
      } catch (e) {
        return { ok: false, error: e instanceof ApsError ? e : new ApsError(e.message || String(e)) };
      }
      const authMs = Date.now() - t0;
      const services = await probeServices(svc);
      return { ok: true, authMs, services };
    },
    { cancellable: false }
  );

  if (!result.ok) {
    svc.lastTest = { ok: false, at: Date.now(), message: result.error.message, hint: result.error.hint, kind: result.error.kind };
    svc.log.error(`Test connection failed: ${result.error.message}`);
    svc.refreshAll();
    const detail = [result.error.hint, warnings.length && `Checked locally: ${warnings.join(' ')}`].filter(Boolean).join('\n\n');
    await vscode.window.showErrorMessage(result.error.message, { modal: true, detail });
    return;
  }
  svc.lastTest = { ok: true, at: Date.now(), authMs: result.authMs, region: p.region, services: result.services, scopes: svc.settings().scopes };
  svc.refreshAll();
  const lines = result.services.map((s) => `${s.ok ? 'OK' : 'FAIL'}  ${s.name}: ${s.note}`);
  const allOk = result.services.every((s) => s.ok);
  const text = `${allOk ? 'Connected' : 'Connected, but some APIs are not available'} to APS (${p.region}) in ${result.authMs} ms.\n${lines.join('\n')}`;
  const pick = await (allOk ? vscode.window.showInformationMessage : vscode.window.showWarningMessage)(text, { modal: true }, 'Open Dashboard');
  if (pick === 'Open Dashboard') vscode.commands.executeCommand('apsDevOps.openDashboard');
}

async function signIn(svc) {
  const redirect = svc.userAuth.getRedirectUri();
  const result = await withProgress(`Signing in to Autodesk (callback ${redirect})`, ({ progress, signal }) =>
    svc.userAuth.signIn({ signal, onStatus: (m) => progress.report({ message: m }) })
  );
  svc.refreshAll();
  vscode.window.showInformationMessage(`Signed in to Autodesk. Session lasts ${formatDuration(result.expiresAt - Date.now())} and refreshes automatically.`);
}

async function signOut(svc) {
  await svc.userAuth.signOut();
  svc.refreshAll();
  vscode.window.showInformationMessage('Signed out. The stored session was removed from the OS keychain.');
}

async function resetTokens(svc) {
  svc.tokens.invalidate();
  svc.userAuth.dropAccessToken();
  vscode.window.setStatusBarMessage('APS token cache cleared', 3000);
}

function register(svc, reg) {
  reg('addProfile', () => addProfile(svc));
  reg('editProfile', () => editProfile(svc));
  reg('removeProfile', () => removeProfile(svc));
  reg('switchProfile', () => switchProfile(svc));
  reg('setRegion', () => setRegion(svc));
  reg('selectScopes', () => selectScopes(svc));
  reg('testConnection', () => testConnection(svc));
  reg('signIn3Legged', () => signIn(svc));
  reg('signOut3Legged', () => signOut(svc));
  reg('resetTokens', () => resetTokens(svc));
  reg('copyCallbackUrl', () => copy(svc.userAuth.getRedirectUri(), 'Callback URL copied: register it in your APS app'));
  reg('showLog', () => svc.log.show());
  reg('refreshAll', () => svc.refreshAll());
}

module.exports = { register, probeServices, objectUrn };
