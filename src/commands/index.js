'use strict';

const vscode = require('vscode');

function registerAll(svc, context) {
  const reg = (id, fn) => {
    context.subscriptions.push(vscode.commands.registerCommand(`apsDevOps.${id}`, (...args) => svc.run(() => fn(...args))));
  };
  require('./connection').register(svc, reg);
  require('./storage').register(svc, reg);
  require('./translation').register(svc, reg);
  require('./automation').register(svc, reg);
  require('./webhooks').register(svc, reg);
  require('../dashboard').register(svc, reg);
}

module.exports = { registerAll };
