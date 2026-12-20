'use strict';

const { REGIONS } = require('../config');
const { ApsError } = require('../errors');
const { sleep } = require('../util');

const enc = encodeURIComponent;
const ACTIVE = new Set(['pending', 'inprogress']);

/** Design Automation v3 */
class DesignAutomationApi {
  constructor(client, getRegion) {
    this.client = client;
    this.getRegion = getRegion;
  }

  _base() {
    return `/da/${(REGIONS[this.getRegion()] || REGIONS.US).daPath}/v3`;
  }

  async _listAll(resource, { signal } = {}) {
    const all = [];
    let page;
    for (let i = 0; i < 50; i++) {
      const r = await this.client.request(`${this._base()}/${resource}`, { query: { page }, signal });
      all.push(...((r && r.data) || []));
      page = r && r.paginationToken;
      if (!page) break;
    }
    return all;
  }

  listEngines(o) {
    return this._listAll('engines', o);
  }

  listAppBundles(o) {
    return this._listAll('appbundles', o);
  }

  listActivities(o) {
    return this._listAll('activities', o);
  }

  /** Returns the app nickname or undefined when none is set. */
  async getNickname() {
    try {
      const r = await this.client.request(`${this._base()}/forgeapps/me`, { retries: 1 });
      return typeof r === 'string' && r ? r : undefined;
    } catch (e) {
      if (e instanceof ApsError && (e.kind === 'not_found' || e.kind === 'forbidden')) return undefined;
      throw e;
    }
  }

  getDetails(kind, id) {
    const resource = { engine: 'engines', appbundle: 'appbundles', activity: 'activities' }[kind];
    if (!resource) throw new ApsError(`Unknown Design Automation resource "${kind}".`, { kind: 'validation' });
    return this.client.request(`${this._base()}/${resource}/${enc(id)}`);
  }

  createWorkItem(body) {
    return this.client.request(`${this._base()}/workitems`, { method: 'POST', body });
  }

  getWorkItem(id, { signal } = {}) {
    return this.client.request(`${this._base()}/workitems/${enc(id)}`, { signal });
  }

  cancelWorkItem(id) {
    return this.client.request(`${this._base()}/workitems/${enc(id)}`, { method: 'DELETE' });
  }

  async waitForWorkItem(id, { signal, onProgress, intervalMs = 3000, timeoutMs = 60 * 60 * 1000, sleepFn = sleep } = {}) {
    const started = Date.now();
    for (;;) {
      const w = await this.getWorkItem(id, { signal });
      if (onProgress) onProgress(w);
      if (!ACTIVE.has(w.status)) return w;
      if (Date.now() - started > timeoutMs) {
        throw new ApsError('Stopped waiting for the work item (1 hour). It may still be running.', { kind: 'timeout' });
      }
      await sleepFn(intervalMs, signal);
    }
  }
}

/** Build a work item skeleton from an activity definition (its parameters become arguments). */
function workItemTemplate(activityId, activity) {
  const args = {};
  const params = (activity && activity.parameters) || {};
  for (const [name, p] of Object.entries(params)) {
    const verb = (p && p.verb) || 'get';
    const isOutput = verb === 'put' || verb === 'post';
    args[name] = isOutput
      ? { url: '', verb, headers: {} }
      : { url: '', verb: verb === 'read' ? 'get' : verb };
  }
  return { activityId, arguments: args };
}

module.exports = { DesignAutomationApi, workItemTemplate, ACTIVE };
