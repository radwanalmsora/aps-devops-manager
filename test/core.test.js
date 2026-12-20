'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mockFetch, json } = require('./helpers');
const { redact, objectUrn, toBase64Url, validateBucketKey, validateHttpsUrl, formatBytes } = require('../src/util');
const { validateCredentialFormat, ApsError } = require('../src/errors');
const { requestToken } = require('../src/auth/oauth');
const { TokenManager } = require('../src/auth/tokenManager');
const { createPkcePair, buildAuthorizeUrl, UserAuth } = require('../src/auth/threeLegged');
const { createCallbackServer } = require('../src/auth/callbackServer');
const { ProfileStore } = require('../src/auth/profiles');
const { ApsClient } = require('../src/api/client');
const { OssApi, PART_SIZE } = require('../src/api/oss');
const { DerivativeApi, buildFormat } = require('../src/api/derivative');
const { DesignAutomationApi, workItemTemplate } = require('../src/api/designAutomation');
const { WebhooksApi, hookRef } = require('../src/api/webhooks');

const noSleep = async () => {};
const tokenResponse = (n = 1, expires = 3599) => json(200, { access_token: `tok-${n}`, token_type: 'Bearer', expires_in: expires });

/* ------------------------------- utilities ------------------------------- */
test('util: urn, redaction, validation', () => {
  assert.equal(objectUrn('b', 'a.rvt'), toBase64Url('urn:adsk.objects:os.object:b/a.rvt'));
  assert.ok(!/[+/=]/.test(objectUrn('bucket', 'some file?.rvt')));
  const r = redact('Authorization: Bearer abc.def.ghi and {"access_token":"zzz123"} secret=SuperSecretValue', ['SuperSecretValue']);
  assert.ok(!r.includes('abc.def.ghi') && !r.includes('zzz123') && !r.includes('SuperSecretValue'));
  assert.equal(validateBucketKey('my-bucket_1.x'), undefined);
  assert.ok(validateBucketKey('Upper'));
  assert.ok(validateBucketKey('ab'));
  assert.equal(validateHttpsUrl('https://example.com/hook'), undefined);
  assert.ok(validateHttpsUrl('http://example.com'));
  assert.ok(validateHttpsUrl('https://localhost:3000/x'));
  assert.equal(formatBytes(1536), '1.50 KB');
});

test('credential format warnings', () => {
  assert.deepEqual(validateCredentialFormat('A'.repeat(32), 'b'.repeat(16)), []);
  assert.ok(validateCredentialFormat('abc def', 'x').length);
  assert.ok(validateCredentialFormat('a'.repeat(16), 'b'.repeat(32)).some((m) => /swapped/.test(m)));
  assert.ok(validateCredentialFormat('same', 'same').length);
});

/* --------------------------------- oauth --------------------------------- */
test('requestToken: Basic auth for confidential, body client_id for public', async () => {
  const f = mockFetch(() => tokenResponse());
  await requestToken({ fetchFn: f, clientId: 'id', clientSecret: 'sec', params: { grant_type: 'client_credentials', scope: 'data:read' } });
  assert.equal(f.calls[0].init.headers.Authorization, `Basic ${Buffer.from('id:sec').toString('base64')}`);
  assert.ok(f.calls[0].init.body.includes('grant_type=client_credentials'));
  await requestToken({ fetchFn: f, clientId: 'pub', params: { grant_type: 'authorization_code', code: 'c' } });
  assert.equal(f.calls[1].init.headers.Authorization, undefined);
  assert.ok(f.calls[1].init.body.includes('client_id=pub'));
});

test('requestToken: failures are explained precisely', async () => {
  const mk = (status, body) => mockFetch(() => json(status, body));
  const run = (f, extra = {}) => requestToken({ fetchFn: f, clientId: 'id', clientSecret: 'sec', params: { grant_type: 'client_credentials' }, ...extra });
  await assert.rejects(run(mk(401, { developerMessage: 'The client_id specified does not exist', errorCode: 'AUTH-001' })), (e) => e.kind === 'client_id');
  await assert.rejects(run(mk(401, { developerMessage: 'Client secret is invalid' })), (e) => e.kind === 'client_secret');
  await assert.rejects(run(mk(401, { error: 'invalid_client' })), (e) => e.kind === 'credentials');
  await assert.rejects(run(mk(400, { error: 'invalid_scope', error_description: 'bad scope' })), (e) => e.kind === 'scope');
  await assert.rejects(run(mk(403, { developerMessage: 'no api access' })), (e) => e.kind === 'forbidden');
  await assert.rejects(run(mk(429, {})), (e) => e.kind === 'rate_limited');
  await assert.rejects(run(mk(503, {})), (e) => e.kind === 'server');
  const net = mockFetch(() => {
    const err = new TypeError('fetch failed');
    err.cause = { code: 'ENOTFOUND' };
    throw err;
  });
  await assert.rejects(run(net), (e) => e.kind === 'network');
  await assert.rejects(
    requestToken({ fetchFn: mk(400, { error: 'invalid_grant' }), clientId: 'i', clientSecret: 's', params: { grant_type: 'refresh_token' } }),
    (e) => e.kind === 'session_expired'
  );
});

/* ------------------------------ token manager ----------------------------- */
test('TokenManager: caches, dedupes, normalises scopes, refreshes before expiry', async () => {
  let now = 1_000_000;
  let n = 0;
  const f = mockFetch(() => tokenResponse(++n, 3600));
  const tm = new TokenManager({
    fetchFn: f,
    now: () => now,
    getDefaultScopes: () => ['b', 'a'],
    getCredentials: async () => ({ profileId: 'p1', clientId: 'id', clientSecret: 'sec' }),
  });
  const [t1, t2] = await Promise.all([tm.getToken(), tm.getToken()]);
  assert.equal(t1, 'tok-1');
  assert.equal(t2, 'tok-1');
  assert.equal(f.calls.length, 1, 'concurrent calls share one request');
  assert.ok(f.calls[0].init.body.includes('scope=a+b'), 'scopes sorted');
  assert.equal(await tm.getToken(['a', 'b']), 'tok-1');
  assert.equal(f.calls.length, 1, 'cache hit');
  now += 3600 * 1000 * 0.97; // inside the refresh window (last 20%)
  assert.equal(await tm.getToken(), 'tok-2');
  assert.equal(f.calls.length, 2);
  assert.equal(await tm.getToken(['viewables:read']), 'tok-3', 'different scopes use a separate token');
  tm.invalidate();
  assert.equal(await tm.getToken(), 'tok-4');
  tm.dispose();
});

test('TokenManager: requires credentials and a secret', async () => {
  const tm = new TokenManager({ fetchFn: mockFetch(() => tokenResponse()), getDefaultScopes: () => ['a'], getCredentials: async () => undefined });
  await assert.rejects(tm.getToken(), (e) => e.kind === 'no_credentials');
  const tm2 = new TokenManager({ fetchFn: mockFetch(() => tokenResponse()), getDefaultScopes: () => ['a'], getCredentials: async () => ({ profileId: 'p', clientId: 'x', clientSecret: '' }) });
  await assert.rejects(tm2.getToken(), (e) => e.kind === 'no_secret');
});

test('TokenManager: background refresh timer renews the token', async () => {
  let n = 0;
  const f = mockFetch(() => tokenResponse(++n, 2)); // 2 s lifetime -> refresh almost immediately
  const tm = new TokenManager({ fetchFn: f, getDefaultScopes: () => ['a'], getCredentials: async () => ({ profileId: 'p', clientId: 'x', clientSecret: 's' }) });
  await tm.getToken();
  await new Promise((r) => setTimeout(r, 2800));
  assert.ok(f.calls.length >= 2, 'a proactive refresh happened');
  tm.dispose();
});

/* ---------------------------------- PKCE ---------------------------------- */
test('PKCE pair and authorize URL', () => {
  const { verifier, challenge } = createPkcePair();
  assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'));
  const u = new URL(buildAuthorizeUrl({ clientId: 'cid', redirectUri: 'http://localhost:7878/callback', scopes: ['data:read', 'account:read'], state: 'st', challenge }));
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('scope'), 'data:read account:read');
  assert.equal(u.searchParams.get('response_type'), 'code');
});

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
}

test('callback server accepts a valid redirect and rejects a bad state', async () => {
  const ok = createCallbackServer({ port: 38917, state: 'good' });
  await ok.listening;
  assert.equal(await get('http://127.0.0.1:38917/other'), 404);
  assert.equal(await get('http://127.0.0.1:38917/callback?code=abc&state=good'), 200);
  assert.equal(await ok.result, 'abc');
  ok.close();

  const bad = createCallbackServer({ port: 38918, state: 'good' });
  await bad.listening;
  assert.equal(await get('http://127.0.0.1:38918/callback?code=abc&state=evil'), 400);
  await assert.rejects(bad.result, /state/);
  bad.close();
});

test('callback server reports a busy port', async () => {
  const blocker = http.createServer().listen(38919, '127.0.0.1');
  await new Promise((r) => blocker.once('listening', r));
  const s = createCallbackServer({ port: 38919, state: 's' });
  await assert.rejects(s.listening, (e) => e.kind === 'port_in_use');
  blocker.close();
});

function memorySecrets() {
  const m = new Map();
  return { get: async (k) => m.get(k), store: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k), _m: m };
}

test('UserAuth: full authorization-code + PKCE flow, then refresh', async () => {
  const secrets = memorySecrets();
  let exchanged;
  const f = mockFetch((url, init) => {
    const body = new URLSearchParams(init.body);
    if (body.get('grant_type') === 'authorization_code') {
      exchanged = body;
      return json(200, { access_token: 'user-1', refresh_token: 'refresh-1', expires_in: 3600 });
    }
    assert.equal(body.get('grant_type'), 'refresh_token');
    assert.equal(body.get('refresh_token'), 'refresh-1');
    return json(200, { access_token: 'user-2', refresh_token: 'refresh-2', expires_in: 3600 });
  });
  let now = Date.now();
  const ua = new UserAuth({
    secrets,
    fetchFn: f,
    now: () => now,
    getProfile: async () => ({ id: 'p1', clientId: 'cid', clientSecret: 'sec' }),
    getSettings: () => ({ callbackPort: 38920, clientType: 'confidential', threeLeggedScopes: ['data:read'] }),
    openExternal: async (url) => {
      const u = new URL(url);
      assert.equal(u.searchParams.get('client_id'), 'cid');
      assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:38920/callback');
      setTimeout(() => get(`http://127.0.0.1:38920/callback?code=thecode&state=${u.searchParams.get('state')}`), 20);
      globalThis.__challenge = u.searchParams.get('code_challenge');
      return true;
    },
  });
  assert.equal(await ua.hasSession(), false);
  await ua.signIn();
  assert.equal(exchanged.get('code'), 'thecode');
  assert.equal(crypto.createHash('sha256').update(exchanged.get('code_verifier')).digest('base64url'), globalThis.__challenge);
  assert.equal(secrets._m.get('apsDevOps.refreshToken.p1'), 'refresh-1');
  assert.equal(await ua.getAccessToken(), 'user-1');
  now += 3600 * 1000; // expired
  assert.equal(await ua.getAccessToken(), 'user-2');
  assert.equal(secrets._m.get('apsDevOps.refreshToken.p1'), 'refresh-2', 'rotated refresh token is stored');
  await ua.signOut();
  assert.equal(await ua.hasSession(), false);
  await assert.rejects(ua.getAccessToken(), (e) => e.kind === 'not_signed_in');
});

test('UserAuth: public client does not send the secret', async () => {
  const secrets = memorySecrets();
  await secrets.store('apsDevOps.refreshToken.p1', 'r');
  const f = mockFetch(() => json(200, { access_token: 'u', expires_in: 3600 }));
  const ua = new UserAuth({
    secrets,
    fetchFn: f,
    getProfile: async () => ({ id: 'p1', clientId: 'cid', clientSecret: 'sec' }),
    getSettings: () => ({ callbackPort: 1, clientType: 'public', threeLeggedScopes: ['data:read'] }),
    openExternal: async () => true,
  });
  await ua.getAccessToken();
  assert.equal(f.calls[0].init.headers.Authorization, undefined);
  assert.ok(f.calls[0].init.body.includes('client_id=cid'));
});

/* -------------------------------- profiles -------------------------------- */
test('ProfileStore keeps the secret out of globalState', async () => {
  const state = new Map();
  const gs = { get: (k, d) => (state.has(k) ? state.get(k) : d), update: async (k, v) => void state.set(k, v) };
  const secrets = memorySecrets();
  const ps = new ProfileStore({ globalState: gs, secrets });
  const id = await ps.add({ name: 'A', clientId: 'cid', clientSecret: 'topsecret', region: 'EMEA' });
  assert.ok(!JSON.stringify([...state.entries()]).includes('topsecret'));
  assert.equal((await ps.getActive({ withSecret: true })).clientSecret, 'topsecret');
  assert.equal(ps.getActiveSync().region, 'EMEA');
  await ps.update(id, { clientId: 'new' });
  assert.equal((await ps.getActive({ withSecret: true })).clientSecret, 'topsecret', 'secret kept when not provided');
  await ps.remove(id);
  assert.equal(ps.getActiveSync(), undefined);
  assert.equal(secrets._m.size, 0);
});

/* --------------------------------- client --------------------------------- */
function makeClient(handler, tokenOpts = {}) {
  const f = mockFetch(handler);
  const tokens = { getToken: async () => 'T', invalidate: () => (tokens.inv = (tokens.inv || 0) + 1), ...tokenOpts };
  return { client: new ApsClient({ tokens, userAuth: { getAccessToken: async () => 'U', dropAccessToken() {} }, fetchFn: f, sleepFn: noSleep }), f, tokens };
}

test('ApsClient: auth header, query, JSON body, retry on 429, re-auth on 401', async () => {
  let n = 0;
  const { client, f, tokens } = makeClient((url, init) => {
    n++;
    if (n === 1) return json(429, {}, { 'retry-after': '0' });
    if (n === 2) return json(401, { reason: 'expired' });
    return json(200, { ok: true });
  });
  const r = await client.request('/oss/v2/buckets', { method: 'POST', query: { region: 'US', skip: undefined }, body: { a: 1 } });
  assert.deepEqual(r, { ok: true });
  assert.equal(f.calls.length, 3);
  assert.equal(tokens.inv, 1);
  assert.equal(f.calls[2].init.headers.Authorization, 'Bearer T');
  assert.equal(f.calls[2].init.headers['Content-Type'], 'application/json');
  assert.equal(f.calls[2].init.body, '{"a":1}');
  assert.ok(f.calls[2].url.endsWith('/oss/v2/buckets?region=US'));
});

test('ApsClient: never sends the token to another host; maps errors', async () => {
  const { client } = makeClient(() => json(409, { reason: 'Bucket already exists' }));
  await assert.rejects(client.request('https://evil.example.com/x'), (e) => e.kind === 'security');
  await assert.rejects(client.request('/oss/v2/buckets', { method: 'POST', body: {} }), (e) => e.kind === 'conflict' && /already exists/.test(e.message));
  const c2 = makeClient(() => json(403, { developerMessage: 'nope' })).client;
  await assert.rejects(c2.request('/x'), (e) => e.kind === 'forbidden' && Boolean(e.hint));
});

test('ApsClient: parses text/empty/204 and user auth', async () => {
  const { client } = makeClient((url) => (url.includes('/t') ? new Response('"nick"', { status: 200 }) : new Response(null, { status: 204 })));
  assert.equal(await client.request('/t'), 'nick');
  assert.equal(await client.request('/e'), null);
  const f = mockFetch(() => json(200, {}));
  const c = new ApsClient({ tokens: {}, userAuth: { getAccessToken: async () => 'USER' }, fetchFn: f });
  await c.request('/project/v1/hubs', { auth: 'user' });
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer USER');
});

/* ----------------------------------- OSS ---------------------------------- */
test('OSS: pagination, create bucket validation, region header', async () => {
  const pages = [
    { items: [{ bucketKey: 'a' }], next: 'https://developer.api.autodesk.com/oss/v2/buckets?region=US&limit=100&startAt=a' },
    { items: [{ bucketKey: 'b' }] },
  ];
  let i = 0;
  const { client, f } = makeClient(() => json(200, pages[i++] || { items: [] }));
  const oss = new OssApi(client, () => 'EMEA');
  const all = await oss.listBuckets();
  assert.deepEqual(all.map((b) => b.bucketKey), ['a', 'b']);
  assert.ok(f.calls[1].url.includes('startAt=a') && f.calls[0].url.includes('region=EMEA'));
  await assert.rejects(oss.createBucket('BAD KEY'), (e) => e.kind === 'validation');
  await oss.createBucket('good-key', 'persistent');
  const last = f.calls[f.calls.length - 1];
  assert.equal(last.init.headers['x-ads-region'], 'EMEA');
  assert.deepEqual(JSON.parse(last.init.body), { bucketKey: 'good-key', access: 'full', policyKey: 'persistent' });
});

test('OSS: multi-part signed upload (S3) and completion', async () => {
  const size = PART_SIZE + 1024 * 1024; // 17 MB -> 2 parts
  const file = path.join(os.tmpdir(), `aps-test-${process.pid}.bin`);
  fs.writeFileSync(file, Buffer.alloc(size, 7));
  const puts = [];
  const apiCalls = [];
  const s3 = mockFetch((url, init) => {
    puts.push({ url, len: init.body.length, auth: init.headers && init.headers.Authorization });
    return new Response(null, { status: 200 });
  });
  const { client } = makeClient((url, init) => {
    apiCalls.push({ url, method: init.method, body: init.body });
    if (init.method === 'POST') return json(200, { objectId: 'urn:adsk.objects:os.object:b/k' });
    return json(200, { uploadKey: 'UK', urls: ['https://s3/p1', 'https://s3/p2'] });
  });
  const oss = new OssApi(client, () => 'US', s3);
  const progress = [];
  const res = await oss.upload('b', 'my file.bin', file, { onProgress: (d, t) => progress.push([d, t]) });
  fs.unlinkSync(file);
  assert.equal(res.objectId, 'urn:adsk.objects:os.object:b/k');
  assert.deepEqual(puts.map((p) => p.len), [PART_SIZE, 1024 * 1024]);
  assert.ok(puts.every((p) => !p.auth), 'no APS token is sent to S3');
  assert.ok(apiCalls[0].url.includes('/objects/my%20file.bin/signeds3upload') && apiCalls[0].url.includes('parts=2'));
  assert.equal(JSON.parse(apiCalls[1].body).uploadKey, 'UK');
  assert.deepEqual(progress[progress.length - 1], [size, size]);
});

/* ------------------------- Model Derivative / DA / hooks ------------------------- */
test('Model Derivative: job body, regions, polling', async () => {
  const bodies = [];
  const statuses = [{ status: 'pending' }, { status: 'inprogress', progress: '50% complete' }, { status: 'success', progress: 'complete' }];
  let k = 0;
  const { client, f } = makeClient((url, init) => {
    if (init.method === 'POST') {
      bodies.push(JSON.parse(init.body));
      return json(200, { result: 'created' });
    }
    return json(200, statuses[k++]);
  });
  const md = new DerivativeApi(client, () => 'EMEA', () => 'wf-1');
  await md.startJob('URN', { format: 'svf2', rootFilename: 'a.iam', force: true });
  assert.ok(f.calls[0].url.includes('/modelderivative/v2/regions/eu/designdata/job'));
  assert.equal(f.calls[0].init.headers['x-ads-force'], 'true');
  assert.deepEqual(bodies[0], {
    input: { urn: 'URN', compressedUri: true, rootFilename: 'a.iam' },
    output: { formats: [{ type: 'svf2', views: ['2d', '3d'] }], destination: { region: 'emea' } },
    misc: { workflow: 'wf-1' },
  });
  const seen = [];
  const m = await md.waitForJob('URN', { sleepFn: noSleep, onProgress: (x) => seen.push(x.status) });
  assert.equal(m.status, 'success');
  assert.deepEqual(seen, ['pending', 'inprogress', 'success']);
  assert.deepEqual(buildFormat('stl'), { type: 'stl' });
  assert.throws(() => buildFormat('nope'));
});

test('Design Automation: region path, template, polling', async () => {
  const { client, f } = makeClient((url) => {
    if (url.includes('/workitems/')) return json(200, { id: 'w', status: f.calls.length < 3 ? 'inprogress' : 'success' });
    return json(200, { data: ['a'] });
  });
  const da = new DesignAutomationApi(client, () => 'EMEA');
  await da.listActivities();
  assert.ok(f.calls[0].url.includes('/da/europe-west/v3/activities'));
  const w = await da.waitForWorkItem('w', { sleepFn: noSleep });
  assert.equal(w.status, 'success');
  const t = workItemTemplate('o.a+prod', { parameters: { inputFile: { verb: 'get' }, result: { verb: 'put' } } });
  assert.deepEqual(t, { activityId: 'o.a+prod', arguments: { inputFile: { url: '', verb: 'get' }, result: { url: '', verb: 'put', headers: {} } } });
});

test('Webhooks: create, status, delete and hook reference', async () => {
  const { client, f } = makeClient(() => json(200, {}));
  const api = new WebhooksApi(client, () => 'US');
  await api.create({ system: 'data', event: 'dm.version.added', callbackUrl: 'https://x.io/h', scope: { folder: 'urn:f' }, filter: '$[?(@.ext==\'rvt\')]' });
  assert.ok(f.calls[0].url.endsWith('/webhooks/v1/systems/data/events/dm.version.added/hooks'));
  assert.deepEqual(JSON.parse(f.calls[0].init.body).scope, { folder: 'urn:f' });
  await api.setStatus({ system: 'data', event: 'e', hookId: 'h' }, 'inactive');
  assert.equal(f.calls[1].init.method, 'PATCH');
  assert.deepEqual(hookRef({ hookId: 'h', __self__: '/webhooks/v1/systems/derivative/events/extraction.finished/hooks/h' }), { system: 'derivative', event: 'extraction.finished', hookId: 'h' });
  await assert.rejects(api.create({ system: 'data' }), (e) => e.kind === 'validation');
});
