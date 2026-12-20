'use strict';

const { ApsError } = require('../errors');

const enc = encodeURIComponent;

/** Derive { system, event, hookId } from a hook payload. */
function hookRef(h) {
  let { system, event } = h;
  const hookId = h.hookId;
  if ((!system || !event) && typeof h.__self__ === 'string') {
    const m = h.__self__.match(/systems\/([^/]+)\/events\/([^/]+)\/hooks\//);
    if (m) {
      system = system || m[1];
      event = event || m[2];
    }
  }
  return { system, event, hookId };
}

/** Webhooks v1 */
class WebhooksApi {
  constructor(client, getRegion) {
    this.client = client;
    this.getRegion = getRegion;
  }

  async list({ signal } = {}) {
    const all = [];
    let pageState;
    for (let i = 0; i < 50; i++) {
      const r = await this.client.request('/webhooks/v1/hooks', {
        query: { pageState },
        headers: { 'x-ads-region': this.getRegion() },
        signal,
      });
      all.push(...((r && r.data) || []));
      pageState = undefined;
      const next = r && r.links && r.links.next;
      if (next) {
        try {
          pageState = new URL(next).searchParams.get('pageState') || undefined;
        } catch {
          pageState = undefined;
        }
      }
      if (!pageState) break;
    }
    return all;
  }

  async create({ system, event, callbackUrl, scope, filter, hookAttribute }) {
    if (!system || !event || !callbackUrl || !scope) {
      throw new ApsError('System, event, callback URL and scope are required.', { kind: 'validation' });
    }
    const body = { callbackUrl, scope };
    if (filter) body.filter = filter;
    if (hookAttribute) body.hookAttribute = hookAttribute;
    return this.client.request(`/webhooks/v1/systems/${enc(system)}/events/${enc(event)}/hooks`, {
      method: 'POST',
      headers: { 'x-ads-region': this.getRegion() },
      body,
      retries: 0,
    });
  }

  async remove(ref) {
    const { system, event, hookId } = hookRef(ref);
    if (!system || !event || !hookId) throw new ApsError('Incomplete webhook reference.', { kind: 'validation' });
    return this.client.request(`/webhooks/v1/systems/${enc(system)}/events/${enc(event)}/hooks/${enc(hookId)}`, { method: 'DELETE' });
  }

  async setStatus(ref, status) {
    const { system, event, hookId } = hookRef(ref);
    if (!system || !event || !hookId) throw new ApsError('Incomplete webhook reference.', { kind: 'validation' });
    return this.client.request(`/webhooks/v1/systems/${enc(system)}/events/${enc(event)}/hooks/${enc(hookId)}`, {
      method: 'PATCH',
      body: { status },
    });
  }
}

module.exports = { WebhooksApi, hookRef };
