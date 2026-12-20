'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { install } = require('./vscode-mock');

test('extension activates and wires every contributed command, view and menu', async () => {
  const mock = install();
  try {
    const pkg = require('../package.json');
    const ext = require('../extension.js');
    const state = new Map();
    const secrets = new Map();
    const context = {
      subscriptions: [],
      globalState: { get: (k, d) => (state.has(k) ? state.get(k) : d), update: async (k, v) => void state.set(k, v) },
      secrets: { get: async (k) => secrets.get(k), store: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k) },
    };
    const svc = ext.activate(context);

    const declared = pkg.contributes.commands.map((c) => c.command).sort();
    const registered = [...mock.registered.keys()].sort();
    assert.deepEqual(registered.filter((c) => !declared.includes(c)), [], 'registered but not declared in package.json');
    assert.deepEqual(declared.filter((c) => !registered.includes(c)), [], 'declared but never registered');

    const viewIds = pkg.contributes.views.apsDevOps.map((v) => v.id).sort();
    assert.deepEqual([...mock.treeViews].sort(), viewIds);

    for (const [menu, list] of Object.entries(pkg.contributes.menus)) {
      for (const m of list) assert.ok(declared.includes(m.command), `${menu} references unknown command ${m.command}`);
    }
    for (const w of pkg.contributes.viewsWelcome) assert.ok(viewIds.includes(w.view));
    assert.ok(require('fs').existsSync(path.join(__dirname, '..', pkg.icon)), 'icon exists');

    // With no profile every tree is empty so the welcome content shows.
    for (const v of Object.values(svc.views)) assert.deepEqual(await v.getChildren(), []);

    // Commands needing credentials fail softly instead of throwing.
    await mock.registered.get('apsDevOps.createBucket')();
    await mock.registered.get('apsDevOps.testConnection')();
    ext.deactivate();
  } finally {
    mock.uninstall();
  }
});
