'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('./vscode-mock');
const { json, mockFetch } = require('./helpers');

test('views, dashboard and viewer render against mocked APS responses', async () => {
  const mock = install();
  try {
    const ext = require('../extension.js');
    const state = new Map();
    const secrets = new Map();
    const context = {
      subscriptions: [],
      globalState: { get: (k, d) => (state.has(k) ? state.get(k) : d), update: async (k, v) => void state.set(k, v) },
      secrets: { get: async (k) => secrets.get(k), store: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k) },
    };
    const svc = ext.activate(context);
    await svc.profiles.add({ name: 'Test', clientId: 'C'.repeat(32), clientSecret: 's'.repeat(16), region: 'EMEA' });

    const f = mockFetch((url) => {
      if (url.includes('/authentication/v2/token')) return json(200, { access_token: 'T', expires_in: 3599 });
      if (url.includes('/oss/v2/buckets/b1/objects')) return json(200, { items: [{ bucketKey: 'b1', objectKey: 'model.rvt', size: 2048, sha1: 'x', objectId: 'o' }] });
      if (url.includes('/oss/v2/buckets')) return json(200, { items: [{ bucketKey: 'b1', policyKey: 'transient', createdDate: Date.now() }] });
      if (url.includes('/forgeapps/me')) return new Response('"mynick"', { status: 200 });
      if (url.includes('/engines')) return json(200, { data: ['Autodesk.Revit+2025'] });
      if (url.includes('/appbundles')) return json(200, { data: ['mynick.Bundle+prod'] });
      if (url.includes('/activities')) return json(200, { data: ['mynick.Act+prod'] });
      if (url.includes('/webhooks/v1/hooks')) return json(200, { data: [{ hookId: 'h1', event: 'dm.version.added', system: 'data', status: 'active', callbackUrl: 'https://x.io', scope: { folder: 'urn:f' } }] });
      return json(404, {});
    });
    svc.client.fetchFn = f;
    svc.tokens.fetchFn = f;

    const buckets = await svc.views.storage.getChildren();
    assert.equal(buckets.length, 1);
    assert.equal(buckets[0].contextValue, 'aps.bucket');
    const objects = await svc.views.storage.getChildren(buckets[0]);
    assert.equal(objects[0].contextValue, 'aps.object');
    assert.equal(objects[0].objectKey, 'model.rvt');

    const da = await svc.views.automation.getChildren();
    assert.equal(da[0].description, 'mynick');
    const acts = await svc.views.automation.getChildren(da.find((n) => n.kind === 'activities'));
    assert.equal(acts[0].contextValue, 'aps.daActivity');

    const hooks = await svc.views.webhooks.getChildren();
    assert.equal(hooks[0].contextValue, 'aps.webhook.active');

    const hubs = await svc.views.hubs.getChildren();
    assert.match(hubs[0].label, /Sign in/);
    const conn = await svc.views.connection.getChildren();
    assert.ok(conn.length >= 6);

    const { render } = require('../src/dashboard');
    const html = render(svc, {}, 'nonce123');
    assert.ok(html.includes('Test connection') && !html.includes('sssssssssssssss'), 'secret is never rendered');

    const { viewerHtml } = require('../src/commands/viewer');
    const v = viewerHtml({ nonce: 'n', cspSource: 'vscode-webview:', urn: 'URN', label: '<x>', env: 'AutodeskProduction2', api: 'streamingV2_EU' });
    assert.ok(v.includes('&lt;x&gt;') && v.includes('streamingV2_EU'));

    // Failed storage call is shown as a row, not thrown.
    svc.client.fetchFn = mockFetch(() => json(403, { developerMessage: 'no' }));
    const err = await svc.views.storage.getChildren();
    assert.equal(err[0].contextValue, 'aps.message');
    ext.deactivate();
  } finally {
    mock.uninstall();
  }
});
