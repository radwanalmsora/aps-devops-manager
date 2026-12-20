'use strict';

const vscode = require('vscode');
const { ApsError } = require('../errors');
const { formatDuration } = require('../util');
const { hookRef } = require('../api/webhooks');
const items = require('./items');

class BaseProvider {
  constructor() {
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
  }

  refresh(el) {
    this._emitter.fire(el);
  }

  getTreeItem(el) {
    return el;
  }

  dispose() {
    this._emitter.dispose();
  }
}

/* ------------------------------ Connection ------------------------------ */
class ConnectionProvider extends BaseProvider {
  constructor(svc) {
    super();
    this.svc = svc;
  }

  async getChildren(el) {
    if (el) return [];
    const { profiles, tokens, userAuth } = this.svc;
    const p = profiles.getActiveSync();
    if (!p) return [];
    const rows = [];
    const row = (label, description, icon, command, tooltip) => {
      const i = items.messageItem(label, { icon, description, command, tooltip });
      i.contextValue = 'aps.connection';
      return i;
    };
    rows.push(row('Profile', p.name, 'account', { command: 'apsDevOps.switchProfile', title: 'Switch profile' }, 'Click to switch profile'));
    rows.push(row('Client ID', `${p.clientId.slice(0, 6)}...${p.clientId.slice(-4)}`, 'key', { command: 'apsDevOps.editProfile', title: 'Update credentials' }, 'Click to update credentials'));
    rows.push(row('Region', p.region, 'globe', { command: 'apsDevOps.setRegion', title: 'Change region' }, 'Click to change region'));

    const mine = tokens.entries().filter((e) => e.profileId === p.id);
    if (mine.length) {
      const soonest = Math.min(...mine.map((e) => e.expiresAt));
      rows.push(row('App token (2-legged)', `valid for ${formatDuration(soonest - Date.now())}, auto-refresh`, 'pass-filled', { command: 'apsDevOps.testConnection', title: 'Test connection' }));
    } else {
      rows.push(row('App token (2-legged)', 'not requested yet', 'circle-large-outline', { command: 'apsDevOps.testConnection', title: 'Test connection' }, 'Click to test the connection'));
    }
    const signed = await userAuth.hasSession();
    rows.push(
      row('User sign-in (3-legged)', signed ? 'signed in' : 'signed out', signed ? 'account' : 'sign-in', {
        command: signed ? 'apsDevOps.signOut3Legged' : 'apsDevOps.signIn3Legged',
        title: signed ? 'Sign out' : 'Sign in',
      }, signed ? 'Click to sign out' : 'Click to sign in (needed for Hubs)')
    );
    rows.push(row('Test connection', 'verify keys, scopes and API access', 'plug', { command: 'apsDevOps.testConnection', title: 'Test connection' }));
    rows.push(row('Open dashboard', '', 'dashboard', { command: 'apsDevOps.openDashboard', title: 'Dashboard' }));
    return rows;
  }
}

/* -------------------------------- Storage -------------------------------- */
class StorageProvider extends BaseProvider {
  constructor(svc) {
    super();
    this.svc = svc;
  }

  async getChildren(el) {
    const { profiles, oss } = this.svc;
    if (!profiles.getActiveSync()) return [];
    try {
      if (!el) {
        const buckets = await oss.listBuckets();
        if (!buckets.length) {
          return [items.messageItem('No buckets in this region', { icon: 'add', description: 'Create one', command: { command: 'apsDevOps.createBucket', title: 'Create bucket' } })];
        }
        return buckets.map((b) => new items.BucketItem(b));
      }
      if (el instanceof items.BucketItem) {
        const objects = await oss.listObjects(el.bucketKey);
        if (!objects.length) return [items.messageItem('Empty bucket', { icon: 'circle-slash' })];
        return objects.map((o) => new items.ObjectItem(el.bucketKey, o));
      }
    } catch (e) {
      this.svc.log.error(`Storage view: ${e && e.message}`);
      return [items.errorItem(e)];
    }
    return [];
  }
}

/* --------------------------------- Hubs ---------------------------------- */
class HubsProvider extends BaseProvider {
  constructor(svc) {
    super();
    this.svc = svc;
  }

  async getChildren(el) {
    const { profiles, userAuth, dm } = this.svc;
    if (!profiles.getActiveSync()) return [];
    try {
      if (!el) {
        if (!(await userAuth.hasSession())) {
          return [items.messageItem('Sign in to browse hubs and projects', { icon: 'sign-in', description: '3-legged', command: { command: 'apsDevOps.signIn3Legged', title: 'Sign in' } })];
        }
        const hubs = await dm.listHubs();
        if (!hubs.length) return [items.messageItem('No hubs visible to this app', { icon: 'circle-slash', tooltip: 'For ACC / BIM 360 the account admin must add your app (Client ID) as a custom integration.' })];
        return hubs.map((h) => new items.HubItem(h));
      }
      if (el instanceof items.HubItem) {
        const projects = await dm.listProjects(el.hubId);
        return projects.length ? projects.map((p) => new items.ProjectItem(el.hubId, p)) : [items.messageItem('No projects', { icon: 'circle-slash' })];
      }
      if (el instanceof items.ProjectItem) {
        const folders = await dm.topFolders(el.hubId, el.projectId);
        return folders.length ? folders.map((f) => new items.FolderItem(el.hubId, el.projectId, f)) : [items.messageItem('No folders', { icon: 'circle-slash' })];
      }
      if (el instanceof items.FolderItem) {
        const contents = await dm.folderContents(el.projectId, el.folderId);
        if (!contents.length) return [items.messageItem('Empty folder', { icon: 'circle-slash' })];
        const folders = contents.filter((c) => c.type === 'folders').map((f) => new items.FolderItem(el.hubId, el.projectId, f));
        const files = contents.filter((c) => c.type === 'items').map((f) => new items.FileItem(el.hubId, el.projectId, f));
        return [...folders, ...files];
      }
    } catch (e) {
      this.svc.log.error(`Hubs view: ${e && e.message}`);
      return [items.errorItem(e)];
    }
    return [];
  }
}

/* ---------------------------- Design Automation --------------------------- */
class AutomationNode extends vscode.TreeItem {
  constructor(label, collapsible, { kind, id, icon, description, contextValue, tooltip } = {}) {
    super(label, collapsible);
    this.kind = kind;
    this.resourceId = id;
    if (icon) this.iconPath = new vscode.ThemeIcon(icon);
    if (description) this.description = description;
    if (tooltip) this.tooltip = tooltip;
    this.contextValue = contextValue || 'aps.daCategory';
  }
}

class AutomationProvider extends BaseProvider {
  constructor(svc) {
    super();
    this.svc = svc;
  }

  async getChildren(el) {
    const { profiles, da } = this.svc;
    if (!profiles.getActiveSync()) return [];
    try {
      if (!el) {
        let nick;
        try {
          nick = await da.getNickname();
        } catch (e) {
          this.svc.log.warn(`Nickname lookup failed: ${e && e.message}`);
        }
        const C = vscode.TreeItemCollapsibleState;
        const nodes = [
          new AutomationNode('Engines', C.Collapsed, { kind: 'engines', icon: 'server-process' }),
          new AutomationNode('AppBundles', C.Collapsed, { kind: 'appbundles', icon: 'package' }),
          new AutomationNode('Activities', C.Collapsed, { kind: 'activities', icon: 'rocket' }),
          new AutomationNode('WorkItems (this session)', C.Collapsed, { kind: 'workitems', icon: 'history' }),
        ];
        nodes.unshift(
          items.messageItem('Nickname', {
            icon: 'tag',
            description: nick || 'not set',
            tooltip: nick ? undefined : 'Design Automation needs an app nickname before you can create bundles or activities.',
          })
        );
        return nodes;
      }
      if (el instanceof AutomationNode) {
        const C = vscode.TreeItemCollapsibleState;
        if (el.kind === 'engines') {
          const ids = await da.listEngines();
          return ids.map((id) => new AutomationNode(id, C.None, { kind: 'engine', id, icon: 'chip', contextValue: 'aps.daEngine' }));
        }
        if (el.kind === 'appbundles') {
          const ids = await da.listAppBundles();
          return ids.map((id) => new AutomationNode(id, C.None, { kind: 'appbundle', id, icon: 'package', contextValue: 'aps.daAppBundle' }));
        }
        if (el.kind === 'activities') {
          const ids = await da.listActivities();
          return ids.map((id) => new AutomationNode(id, C.None, { kind: 'activity', id, icon: 'rocket', contextValue: 'aps.daActivity' }));
        }
        if (el.kind === 'workitems') {
          const list = this.svc.workItems;
          if (!list.length) return [items.messageItem('No work items yet', { icon: 'circle-slash', description: 'Run one from an Activity' })];
          return list.map((w) => {
            const icon = w.status === 'success' ? 'pass' : w.status === 'pending' || w.status === 'inprogress' ? 'sync' : 'error';
            return new AutomationNode(w.id, C.None, {
              kind: 'workitem',
              id: w.id,
              icon,
              description: `${w.status} · ${w.activityId}`,
              contextValue: 'aps.daWorkItem',
              tooltip: `Created ${new Date(w.createdAt).toLocaleString()}`,
            });
          });
        }
      }
    } catch (e) {
      this.svc.log.error(`Automation view: ${e && e.message}`);
      return [items.errorItem(e)];
    }
    return [];
  }
}

/* -------------------------------- Webhooks -------------------------------- */
class WebhookItem extends vscode.TreeItem {
  constructor(hook) {
    super(hook.event || 'webhook', vscode.TreeItemCollapsibleState.None);
    this.hook = hook;
    const ref = hookRef(hook);
    this.ref = ref;
    const active = hook.status === 'active';
    this.contextValue = active ? 'aps.webhook.active' : 'aps.webhook.inactive';
    this.iconPath = new vscode.ThemeIcon(active ? 'broadcast' : 'debug-pause');
    this.description = `${ref.system || ''} · ${hook.status || ''}`;
    this.tooltip = items.md([
      `**${hook.event}** (${ref.system || 'unknown system'})`,
      `Callback: ${hook.callbackUrl}`,
      `Scope: \`${JSON.stringify(hook.scope || {})}\``,
      `Id: \`${hook.hookId}\``,
    ]);
  }
}

class WebhooksProvider extends BaseProvider {
  constructor(svc) {
    super();
    this.svc = svc;
  }

  async getChildren(el) {
    const { profiles, hooks } = this.svc;
    if (!profiles.getActiveSync() || el) return [];
    try {
      const list = await hooks.list();
      if (!list.length) {
        return [items.messageItem('No webhooks', { icon: 'add', description: 'Create one', command: { command: 'apsDevOps.createWebhook', title: 'Create webhook' } })];
      }
      return list.map((h) => new WebhookItem(h));
    } catch (e) {
      this.svc.log.error(`Webhooks view: ${e && e.message}`);
      return [items.errorItem(e)];
    }
  }
}

module.exports = { ConnectionProvider, StorageProvider, HubsProvider, AutomationProvider, WebhooksProvider, AutomationNode, WebhookItem, ApsError };
