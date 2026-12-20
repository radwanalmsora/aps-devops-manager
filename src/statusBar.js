'use strict';

const vscode = require('vscode');

function createStatusBar(svc) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  const update = () => {
    const p = svc.profiles.getActiveSync();
    if (!p) {
      item.text = '$(cloud) APS: add credentials';
      item.tooltip = 'APS DevOps Manager - click to add your Client ID and Secret';
      item.command = 'apsDevOps.addProfile';
    } else {
      const live = svc.tokens.entries().some((e) => e.profileId === p.id);
      item.text = `$(cloud) APS: ${p.name} - ${p.region}`;
      item.tooltip = new vscode.MarkdownString(`**APS DevOps Manager**\n\nProfile: ${p.name}\n\nRegion: ${p.region}\n\nToken: ${live ? 'active (auto-refresh)' : 'not requested yet'}\n\nClick to open the dashboard`);
      item.command = 'apsDevOps.openDashboard';
    }
    item.show();
  };
  update();
  return { item, update, dispose: () => item.dispose() };
}

module.exports = { createStatusBar };
