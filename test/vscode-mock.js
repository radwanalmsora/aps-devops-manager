'use strict';

/** Minimal fake of the `vscode` module, enough to load and activate the extension in Node. */
const Module = require('module');

class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (fn) => {
      this.listeners.push(fn);
      return { dispose() {} };
    };
  }
  fire(v) {
    this.listeners.forEach((l) => l(v));
  }
  dispose() {}
}
class TreeItem {
  constructor(label, collapsibleState) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}
class ThemeIcon {
  constructor(id) {
    this.id = id;
  }
}
ThemeIcon.File = new ThemeIcon('file');
class MarkdownString {
  constructor(v) {
    this.value = v;
  }
}
const Uri = {
  file: (p) => ({ scheme: 'file', fsPath: p, path: p }),
  parse: (s) => ({ scheme: 'https', toString: () => s }),
  from: (o) => ({ ...o }),
};

function createVscode() {
  const registered = new Map();
  const treeViews = [];
  const vscode = {
    EventEmitter,
    TreeItem,
    ThemeIcon,
    MarkdownString,
    Uri,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ProgressLocation: { Notification: 15 },
    ViewColumn: { Active: -1, Beside: -2 },
    ConfigurationTarget: { Global: 1 },
    window: {
      createOutputChannel: () => ({ debug() {}, info() {}, warn() {}, error() {}, show() {}, dispose() {} }),
      createTreeView: (id, o) => {
        treeViews.push(id);
        return { dispose() {}, id, provider: o.treeDataProvider };
      },
      createStatusBarItem: () => ({ show() {}, dispose() {} }),
      createWebviewPanel: () => ({ webview: {}, reveal() {}, onDidDispose() {} }),
      showErrorMessage: async () => undefined,
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
      setStatusBarMessage() {},
    },
    commands: {
      registerCommand: (id, fn) => {
        registered.set(id, fn);
        return { dispose() {} };
      },
      executeCommand: async () => undefined,
    },
    workspace: {
      getConfiguration: () => ({ get: (_k, d) => d, update: async () => {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    env: { openExternal: async () => true, clipboard: { writeText: async () => {} } },
  };
  return { vscode, registered, treeViews };
}

function install() {
  const mock = createVscode();
  const orig = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'vscode') return mock.vscode;
    return orig.call(this, request, ...rest);
  };
  return { ...mock, uninstall: () => (Module._load = orig) };
}

module.exports = { install };
