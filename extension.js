'use strict';

const vscode = require('vscode');
const { EventEmitter } = require('events');
const { ProfileStore } = require('./src/auth/profiles');
const { TokenManager } = require('./src/auth/tokenManager');
const { UserAuth } = require('./src/auth/threeLegged');
const { ApsClient } = require('./src/api/client');
const { OssApi } = require('./src/api/oss');
const { DerivativeApi } = require('./src/api/derivative');
const { DesignAutomationApi } = require('./src/api/designAutomation');
const { WebhooksApi } = require('./src/api/webhooks');
const { DataManagementApi } = require('./src/api/dataManagement');
const { ApsError } = require('./src/errors');
const { isAbort } = require('./src/util');
const { createLogger } = require('./src/logger');
const { getSettings } = require('./src/settings');
const { createStatusBar } = require('./src/statusBar');
const { registerAll } = require('./src/commands');
const { ConnectionProvider, StorageProvider, HubsProvider, AutomationProvider, WebhooksProvider } = require('./src/views/providers');

function activate(context) {
  const log = createLogger();
  const bus = new EventEmitter();
  const svc = { context, log, workItems: [], lastTest: undefined, settings: getSettings };

  svc.profiles = new ProfileStore({ globalState: context.globalState, secrets: context.secrets, defaultRegion: () => getSettings().defaultRegion });
  svc.getRegion = () => {
    const p = svc.profiles.getActiveSync();
    return (p && p.region) || getSettings().defaultRegion;
  };

  svc.tokens = new TokenManager({
    log,
    getDefaultScopes: () => getSettings().scopes,
    getCredentials: async () => {
      const p = await svc.profiles.getActive({ withSecret: true });
      if (!p) return undefined;
      log.addSecret(p.clientSecret);
      return { profileId: p.id, clientId: p.clientId, clientSecret: p.clientSecret };
    },
  });

  svc.userAuth = new UserAuth({
    secrets: context.secrets,
    log,
    getProfile: async () => {
      const p = await svc.profiles.getActive({ withSecret: true });
      if (p) log.addSecret(p.clientSecret);
      return p;
    },
    getSettings,
    openExternal: (url) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
  });

  svc.client = new ApsClient({ tokens: svc.tokens, userAuth: svc.userAuth, log, getTimeout: () => getSettings().timeoutMs });
  svc.oss = new OssApi(svc.client, svc.getRegion);
  svc.md = new DerivativeApi(svc.client, svc.getRegion, () => getSettings().workflowId);
  svc.da = new DesignAutomationApi(svc.client, svc.getRegion);
  svc.hooks = new WebhooksApi(svc.client, svc.getRegion);
  svc.dm = new DataManagementApi(svc.client);

  svc.views = {
    connection: new ConnectionProvider(svc),
    storage: new StorageProvider(svc),
    hubs: new HubsProvider(svc),
    automation: new AutomationProvider(svc),
    webhooks: new WebhooksProvider(svc),
  };

  svc.onDidRefresh = (fn) => {
    bus.on('refresh', fn);
    return () => bus.off('refresh', fn);
  };
  const statusBar = createStatusBar(svc);

  svc.refreshAll = () => {
    for (const v of Object.values(svc.views)) v.refresh();
    statusBar.update();
    bus.emit('refresh');
  };

  svc.run = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (isAbort(e)) return undefined;
      const err = e instanceof ApsError ? e : new ApsError((e && e.message) || String(e));
      log.error(`${err.kind}: ${err.message}${err.status ? ` [${err.status}]` : ''}${err.url ? ` ${err.url}` : ''}`);
      const actions = [];
      if (err.kind === 'no_credentials') actions.push('Add Credentials');
      if (err.kind === 'not_signed_in' || err.kind === 'session_expired') actions.push('Sign In');
      actions.push('Show Log');
      const choice = await vscode.window.showErrorMessage(err.userMessage, ...actions);
      if (choice === 'Add Credentials') vscode.commands.executeCommand('apsDevOps.addProfile');
      else if (choice === 'Sign In') vscode.commands.executeCommand('apsDevOps.signIn3Legged');
      else if (choice === 'Show Log') log.show();
      return undefined;
    }
  };

  const setContext = () => vscode.commands.executeCommand('setContext', 'apsDevOps.hasProfile', !!svc.profiles.getActiveSync());
  setContext();

  svc.profiles.on('change', () => {
    setContext();
    svc.tokens.invalidate();
    svc.userAuth.dropAccessToken();
    svc.refreshAll();
  });
  svc.tokens.on('change', () => {
    svc.views.connection.refresh();
    statusBar.update();
    bus.emit('refresh');
  });
  svc.userAuth.on('change', () => {
    svc.views.connection.refresh();
    svc.views.hubs.refresh();
    bus.emit('refresh');
  });

  const treeOptions = (id, provider) => vscode.window.createTreeView(id, { treeDataProvider: provider, showCollapseAll: true });
  context.subscriptions.push(
    treeOptions('apsDevOps.connection', svc.views.connection),
    treeOptions('apsDevOps.storage', svc.views.storage),
    treeOptions('apsDevOps.hubs', svc.views.hubs),
    treeOptions('apsDevOps.automation', svc.views.automation),
    treeOptions('apsDevOps.webhooks', svc.views.webhooks),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('apsDevOps')) return;
      if (e.affectsConfiguration('apsDevOps.scopes') || e.affectsConfiguration('apsDevOps.threeLeggedScopes')) {
        svc.tokens.invalidate();
        svc.userAuth.dropAccessToken();
      }
      svc.refreshAll();
    }),
    statusBar,
    { dispose: () => svc.tokens.dispose() },
    { dispose: () => log.dispose() }
  );
  for (const v of Object.values(svc.views)) context.subscriptions.push(v);

  registerAll(svc, context);
  log.info('APS DevOps Manager activated.');
  return svc;
}

function deactivate() {}

module.exports = { activate, deactivate };
