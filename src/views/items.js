'use strict';

const vscode = require('vscode');
const { formatBytes } = require('../util');
const { hubKind } = require('../api/dataManagement');

function md(lines) {
  const m = new vscode.MarkdownString(lines.join('\n\n'));
  m.isTrusted = false;
  return m;
}

function messageItem(label, { icon = 'info', tooltip, command, description } = {}) {
  const i = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  i.iconPath = new vscode.ThemeIcon(icon);
  if (tooltip) i.tooltip = tooltip;
  if (description) i.description = description;
  if (command) i.command = command;
  i.contextValue = 'aps.message';
  return i;
}

function errorItem(e) {
  const text = (e && e.message) || String(e);
  return messageItem(text.length > 80 ? `${text.slice(0, 77)}...` : text, {
    icon: 'error',
    tooltip: (e && e.userMessage) || text,
    command: { command: 'apsDevOps.showLog', title: 'Show log' },
  });
}

class BucketItem extends vscode.TreeItem {
  constructor(bucket) {
    super(bucket.bucketKey, vscode.TreeItemCollapsibleState.Collapsed);
    this.bucket = bucket;
    this.bucketKey = bucket.bucketKey;
    this.contextValue = 'aps.bucket';
    this.iconPath = new vscode.ThemeIcon('database');
    this.description = bucket.policyKey || '';
    const created = bucket.createdDate ? new Date(Number(bucket.createdDate)).toLocaleString() : '';
    this.tooltip = md([`**${bucket.bucketKey}**`, `Retention policy: \`${bucket.policyKey}\``, created ? `Created: ${created}` : '']);
  }
}

class ObjectItem extends vscode.TreeItem {
  constructor(bucketKey, obj) {
    super(obj.objectKey, vscode.TreeItemCollapsibleState.None);
    this.bucketKey = bucketKey;
    this.objectKey = obj.objectKey;
    this.object = obj;
    this.contextValue = 'aps.object';
    this.resourceUri = vscode.Uri.from({ scheme: 'aps-object', path: `/${obj.objectKey}` });
    this.iconPath = vscode.ThemeIcon.File;
    this.description = formatBytes(obj.size);
    this.tooltip = md([`**${obj.objectKey}**`, `Size: ${formatBytes(obj.size)}`, `SHA-1: \`${obj.sha1 || 'n/a'}\``, `Object id: \`${obj.objectId || 'n/a'}\``]);
  }
}

class HubItem extends vscode.TreeItem {
  constructor(hub) {
    super(hub.attributes.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.hub = hub;
    this.hubId = hub.id;
    this.contextValue = 'aps.hub';
    this.iconPath = new vscode.ThemeIcon('organization');
    this.description = hubKind(hub.attributes.extension && hub.attributes.extension.type);
    this.tooltip = md([`**${hub.attributes.name}**`, `Id: \`${hub.id}\``]);
  }
}

class ProjectItem extends vscode.TreeItem {
  constructor(hubId, project) {
    super(project.attributes.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.hubId = hubId;
    this.projectId = project.id;
    this.contextValue = 'aps.project';
    this.iconPath = new vscode.ThemeIcon('project');
    this.tooltip = md([`**${project.attributes.name}**`, `Id: \`${project.id}\``]);
  }
}

class FolderItem extends vscode.TreeItem {
  constructor(hubId, projectId, folder) {
    const name = folder.attributes.displayName || folder.attributes.name;
    super(name, vscode.TreeItemCollapsibleState.Collapsed);
    this.hubId = hubId;
    this.projectId = projectId;
    this.folderId = folder.id;
    this.contextValue = 'aps.hubFolder';
    this.iconPath = new vscode.ThemeIcon('folder');
    this.tooltip = md([`**${name}**`, `Folder URN: \`${folder.id}\``]);
  }
}

class FileItem extends vscode.TreeItem {
  constructor(hubId, projectId, item) {
    const name = item.attributes.displayName || item.attributes.name;
    super(name, vscode.TreeItemCollapsibleState.None);
    this.hubId = hubId;
    this.projectId = projectId;
    this.itemId = item.id;
    this.fileName = name;
    this.contextValue = 'aps.hubItem';
    this.resourceUri = vscode.Uri.from({ scheme: 'aps-object', path: `/${name}` });
    this.iconPath = vscode.ThemeIcon.File;
    this.tooltip = md([`**${name}**`, `Item id: \`${item.id}\``]);
  }
}

module.exports = { messageItem, errorItem, BucketItem, ObjectItem, HubItem, ProjectItem, FolderItem, FileItem, md };
