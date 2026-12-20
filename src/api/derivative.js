'use strict';

const { REGIONS, TRANSLATION_FORMATS } = require('../config');
const { ApsError } = require('../errors');
const { sleep } = require('../util');

const enc = encodeURIComponent;
const TERMINAL = new Set(['success', 'failed', 'timeout']);

function buildFormat(formatId) {
  const f = TRANSLATION_FORMATS.find((x) => x.id === formatId);
  if (!f) throw new ApsError(`Unsupported output format "${formatId}".`, { kind: 'validation' });
  return f.views ? { type: f.id, views: ['2d', '3d'] } : { type: f.id };
}

/** Flatten a manifest into something easy to display. */
function summarizeManifest(m) {
  const out = { status: m.status, progress: m.progress, region: m.region, derivatives: [], messages: [] };
  const walk = (node, outputType) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.messages)) {
      for (const msg of node.messages) out.messages.push({ type: msg.type, message: msg.message || msg.code, code: msg.code });
    }
    for (const c of node.children || []) walk(c, outputType);
  };
  for (const d of m.derivatives || []) {
    out.derivatives.push({ outputType: d.outputType, status: d.status, progress: d.progress });
    walk(d, d.outputType);
  }
  return out;
}

/** Model Derivative v2 */
class DerivativeApi {
  constructor(client, getRegion, getWorkflowId = () => '') {
    this.client = client;
    this.getRegion = getRegion;
    this.getWorkflowId = getWorkflowId;
  }

  _base() {
    return `/modelderivative/v2${(REGIONS[this.getRegion()] || REGIONS.US).mdPrefix}`;
  }

  async startJob(urn, { format = 'svf2', rootFilename, force = false, auth = 'app', signal } = {}) {
    const region = REGIONS[this.getRegion()] || REGIONS.US;
    const body = {
      input: { urn },
      output: { formats: [buildFormat(format)], destination: { region: region.mdDestination } },
    };
    if (rootFilename) {
      body.input.compressedUri = true;
      body.input.rootFilename = rootFilename;
    }
    const workflow = this.getWorkflowId();
    if (workflow) body.misc = { workflow };
    return this.client.request(`${this._base()}/designdata/job`, {
      method: 'POST',
      headers: force ? { 'x-ads-force': 'true' } : {},
      body,
      auth,
      signal,
    });
  }

  async getManifest(urn, { auth = 'app', signal } = {}) {
    return this.client.request(`${this._base()}/designdata/${enc(urn)}/manifest`, { auth, signal });
  }

  async deleteManifest(urn, { auth = 'app' } = {}) {
    return this.client.request(`${this._base()}/designdata/${enc(urn)}/manifest`, { method: 'DELETE', auth });
  }

  /** Poll until the translation finishes. onProgress(manifest) is called after every poll. */
  async waitForJob(urn, { auth = 'app', signal, onProgress, intervalMs = 4000, timeoutMs = 30 * 60 * 1000, sleepFn = sleep } = {}) {
    const started = Date.now();
    let notFound = 0;
    for (;;) {
      let m;
      try {
        m = await this.getManifest(urn, { auth, signal });
      } catch (e) {
        if (e instanceof ApsError && e.kind === 'not_found' && notFound < 5) {
          notFound++;
          await sleepFn(intervalMs, signal);
          continue;
        }
        throw e;
      }
      if (onProgress) onProgress(m);
      if (m && TERMINAL.has(m.status)) return m;
      if (Date.now() - started > timeoutMs) {
        throw new ApsError('Stopped waiting for the translation (30 minutes). The job may still be running.', { kind: 'timeout' });
      }
      await sleepFn(intervalMs, signal);
    }
  }
}

module.exports = { DerivativeApi, summarizeManifest, buildFormat };
