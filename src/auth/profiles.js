'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { DEFAULT_REGION } = require('../config');

const LIST_KEY = 'apsDevOps.profiles';
const ACTIVE_KEY = 'apsDevOps.activeProfile';

/**
 * Credential profiles. Non-secret metadata lives in globalState,
 * the Client Secret lives only in SecretStorage (OS keychain).
 */
class ProfileStore extends EventEmitter {
  constructor({ globalState, secrets, defaultRegion = () => DEFAULT_REGION }) {
    super();
    this.globalState = globalState;
    this.secrets = secrets;
    this.defaultRegion = defaultRegion;
  }

  _secretKey(id) {
    return `apsDevOps.clientSecret.${id}`;
  }

  list() {
    return this.globalState.get(LIST_KEY, []).map((p) => ({ ...p }));
  }

  getActiveSync() {
    const list = this.list();
    if (!list.length) return undefined;
    const id = this.globalState.get(ACTIVE_KEY);
    const p = list.find((x) => x.id === id) || list[0];
    return { ...p, region: p.region || this.defaultRegion() };
  }

  async getActive({ withSecret = false } = {}) {
    const p = this.getActiveSync();
    if (!p) return undefined;
    if (!withSecret) return p;
    const secret = await this.secrets.get(this._secretKey(p.id));
    return { ...p, clientSecret: secret || '' };
  }

  async getById(id, { withSecret = false } = {}) {
    const p = this.list().find((x) => x.id === id);
    if (!p) return undefined;
    if (!withSecret) return p;
    return { ...p, clientSecret: (await this.secrets.get(this._secretKey(id))) || '' };
  }

  async _save(list) {
    await this.globalState.update(LIST_KEY, list);
  }

  async add({ name, clientId, clientSecret, region }) {
    const id = crypto.randomUUID();
    const list = this.list();
    list.push({ id, name, clientId, region: region || this.defaultRegion() });
    await this._save(list);
    if (clientSecret) await this.secrets.store(this._secretKey(id), clientSecret);
    await this.globalState.update(ACTIVE_KEY, id);
    this.emit('change');
    return id;
  }

  /** patch: { name?, clientId?, region?, clientSecret? }. clientSecret === undefined keeps the stored one. */
  async update(id, patch) {
    const list = this.list();
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const { clientSecret, ...meta } = patch;
    list[idx] = { ...list[idx], ...meta };
    await this._save(list);
    if (clientSecret !== undefined) {
      if (clientSecret) await this.secrets.store(this._secretKey(id), clientSecret);
      else await this.secrets.delete(this._secretKey(id));
    }
    this.emit('change');
  }

  async remove(id) {
    const list = this.list().filter((p) => p.id !== id);
    await this._save(list);
    await this.secrets.delete(this._secretKey(id));
    if (this.globalState.get(ACTIVE_KEY) === id) await this.globalState.update(ACTIVE_KEY, list[0] ? list[0].id : undefined);
    this.emit('change');
  }

  async setActive(id) {
    await this.globalState.update(ACTIVE_KEY, id);
    this.emit('change');
  }

  async setRegion(id, region) {
    await this.update(id, { region });
  }
}

module.exports = { ProfileStore };
