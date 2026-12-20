'use strict';

const vscode = require('vscode');
const { safeJson } = require('../util');

function ask(options) {
  return vscode.window.showInputBox({ ignoreFocusOut: true, ...options });
}

async function showJson(value, title) {
  const doc = await vscode.workspace.openTextDocument({ language: 'json', content: typeof value === 'string' ? value : safeJson(value) });
  await vscode.window.showTextDocument(doc, { preview: false });
  if (title) vscode.window.setStatusBarMessage(title, 4000);
}

async function showText(text, language = 'plaintext') {
  const doc = await vscode.workspace.openTextDocument({ language, content: text });
  await vscode.window.showTextDocument(doc, { preview: false });
}

/** Cancellable notification progress. task({ progress, signal }) */
function withProgress(title, task, { cancellable = true } = {}) {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable }, (progress, token) => {
    const ac = new AbortController();
    const sub = token.onCancellationRequested(() => ac.abort());
    return Promise.resolve(task({ progress, signal: ac.signal })).finally(() => sub.dispose());
  });
}

async function confirm(message, detail, action = 'Delete') {
  const choice = await vscode.window.showWarningMessage(message, { modal: true, detail }, action);
  return choice === action;
}

async function copy(text, message) {
  await vscode.env.clipboard.writeText(text);
  vscode.window.setStatusBarMessage(message || 'Copied to clipboard', 3000);
}

module.exports = { ask, showJson, showText, withProgress, confirm, copy };
