'use strict';

const enc = encodeURIComponent;

/** Data Management / Hubs / Projects (all calls use the signed-in user: 3-legged). */
class DataManagementApi {
  constructor(client) {
    this.client = client;
  }

  async _all(path, query) {
    const out = [];
    let url = path;
    for (let i = 0; i < 40; i++) {
      const r = await this.client.request(url, { auth: 'user', query: i === 0 ? query : undefined });
      out.push(...((r && r.data) || []));
      const next = r && r.links && r.links.next && r.links.next.href;
      if (!next) break;
      url = next;
    }
    return out;
  }

  listHubs() {
    return this._all('/project/v1/hubs');
  }

  listProjects(hubId) {
    return this._all(`/project/v1/hubs/${enc(hubId)}/projects`);
  }

  async topFolders(hubId, projectId) {
    const r = await this.client.request(`/project/v1/hubs/${enc(hubId)}/projects/${enc(projectId)}/topFolders`, { auth: 'user' });
    return (r && r.data) || [];
  }

  folderContents(projectId, folderId) {
    return this._all(`/data/v1/projects/${enc(projectId)}/folders/${enc(folderId)}/contents`);
  }

  /** Latest version of an item. data.id is the version URN used for translation. */
  async itemTip(projectId, itemId) {
    const r = await this.client.request(`/data/v1/projects/${enc(projectId)}/items/${enc(itemId)}/tip`, { auth: 'user' });
    return r && r.data;
  }
}

function hubKind(extType) {
  const t = String(extType || '');
  if (/bim360/i.test(t)) return 'ACC / BIM 360';
  if (/a360|personal/i.test(t)) return 'Fusion Team';
  if (/core/i.test(t)) return 'Autodesk Docs';
  return 'Hub';
}

module.exports = { DataManagementApi, hubKind };
