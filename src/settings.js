'use strict';

const vscode = require('vscode');
const { DEFAULT_SCOPES, DEFAULT_THREE_LEGGED_SCOPES, DEFAULT_REGION, REGIONS } = require('./config');

function cleanList(v, fallback) {
  const list = Array.isArray(v) ? v.map((s) => String(s).trim()).filter(Boolean) : [];
  return list.length ? list : fallback;
}

function getSettings() {
  const c = vscode.workspace.getConfiguration('apsDevOps');
  const region = c.get('defaultRegion', DEFAULT_REGION);
  const port = Number(c.get('oauth.callbackPort', 7878));
  return {
    scopes: cleanList(c.get('scopes'), DEFAULT_SCOPES),
    threeLeggedScopes: cleanList(c.get('threeLeggedScopes'), DEFAULT_THREE_LEGGED_SCOPES),
    callbackPort: Number.isInteger(port) && port > 0 && port < 65536 ? port : 7878,
    clientType: c.get('oauth.clientType', 'confidential') === 'public' ? 'public' : 'confidential',
    defaultFormat: c.get('translation.defaultFormat', 'svf2'),
    workflowId: String(c.get('translation.workflowId', '') || '').trim(),
    defaultRegion: REGIONS[region] ? region : DEFAULT_REGION,
    timeoutMs: Math.max(5000, Number(c.get('http.timeoutMs', 60000)) || 60000),
  };
}

module.exports = { getSettings };
