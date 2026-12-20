'use strict';

const vscode = require('vscode');
const { redact } = require('./util');

/** Output channel logger that scrubs credentials before anything is written. */
function createLogger() {
  const channel = vscode.window.createOutputChannel('APS DevOps Manager', { log: true });
  const secrets = new Set();
  const clean = (m) => redact(m, [...secrets]);
  return {
    channel,
    addSecret(s) {
      if (s) secrets.add(String(s));
    },
    debug: (m) => channel.debug(clean(m)),
    info: (m) => channel.info(clean(m)),
    warn: (m) => channel.warn(clean(m)),
    error: (m) => channel.error(clean(m)),
    show: () => channel.show(true),
    dispose: () => channel.dispose(),
  };
}

module.exports = { createLogger };
