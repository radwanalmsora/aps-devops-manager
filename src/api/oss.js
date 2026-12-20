'use strict';

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { ApsError, errorFromResponse, networkError } = require('../errors');
const { validateBucketKey, composeSignal, sleep } = require('../util');

const enc = encodeURIComponent;
const PART_SIZE = 16 * 1024 * 1024; // 16 MB (S3 minimum is 5 MB, except the last part)
const MAX_PAGES = 100;

function nextStartAt(nextUrl) {
  if (!nextUrl) return undefined;
  try {
    return new URL(nextUrl).searchParams.get('startAt') || undefined;
  } catch {
    return undefined;
  }
}

/** Object Storage Service (OSS) v2 */
class OssApi {
  constructor(client, getRegion, fetchFn = fetch) {
    this.client = client;
    this.getRegion = getRegion;
    this.fetchFn = fetchFn;
  }

  async listBuckets({ signal } = {}) {
    const region = this.getRegion();
    const all = [];
    let startAt;
    for (let i = 0; i < MAX_PAGES; i++) {
      const r = await this.client.request('/oss/v2/buckets', { query: { region, limit: 100, startAt }, signal });
      all.push(...((r && r.items) || []));
      startAt = nextStartAt(r && r.next);
      if (!startAt) break;
    }
    return all;
  }

  async createBucket(bucketKey, policyKey = 'transient') {
    const invalid = validateBucketKey(bucketKey);
    if (invalid) throw new ApsError(invalid, { kind: 'validation' });
    return this.client.request('/oss/v2/buckets', {
      method: 'POST',
      headers: { 'x-ads-region': this.getRegion() },
      body: { bucketKey, access: 'full', policyKey },
    });
  }

  async deleteBucket(bucketKey) {
    return this.client.request(`/oss/v2/buckets/${enc(bucketKey)}`, { method: 'DELETE' });
  }

  async listObjects(bucketKey, { signal, beginsWith } = {}) {
    const all = [];
    let startAt;
    for (let i = 0; i < MAX_PAGES; i++) {
      const r = await this.client.request(`/oss/v2/buckets/${enc(bucketKey)}/objects`, {
        query: { limit: 100, startAt, beginsWith },
        signal,
      });
      all.push(...((r && r.items) || []));
      startAt = nextStartAt(r && r.next);
      if (!startAt) break;
    }
    return all;
  }

  async getObjectDetails(bucketKey, objectKey) {
    return this.client.request(`/oss/v2/buckets/${enc(bucketKey)}/objects/${enc(objectKey)}/details`);
  }

  async deleteObject(bucketKey, objectKey) {
    return this.client.request(`/oss/v2/buckets/${enc(bucketKey)}/objects/${enc(objectKey)}`, { method: 'DELETE' });
  }

  /** Short-lived signed URL to download an object (no auth header needed to use it). */
  async getDownloadUrl(bucketKey, objectKey, minutes = 10, { signal } = {}) {
    const r = await this.client.request(`/oss/v2/buckets/${enc(bucketKey)}/objects/${enc(objectKey)}/signeds3download`, {
      query: { minutesExpiration: minutes },
      signal,
    });
    if (!r || !r.url) throw new ApsError('Autodesk did not return a download URL for this object.', { kind: 'http' });
    return r;
  }

  async download(bucketKey, objectKey, destPath, { onProgress, signal } = {}) {
    const info = await this.getDownloadUrl(bucketKey, objectKey, 10, { signal });
    let res;
    try {
      res = await this.fetchFn(info.url, { signal });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw networkError(e);
    }
    if (!res.ok) throw await errorFromResponse(res, { url: 'signed download' });
    const total = Number(res.headers.get('content-length')) || Number(info.size) || 0;
    let received = 0;
    const src = Readable.fromWeb(res.body);
    src.on('data', (c) => {
      received += c.length;
      if (onProgress) onProgress(received, total);
    });
    await pipeline(src, fs.createWriteStream(destPath), signal ? { signal } : undefined);
    return { bytes: received };
  }

  /**
   * Upload using the signed S3 multi-part flow (supports large files).
   * onProgress(bytesDone, totalBytes)
   */
  async upload(bucketKey, objectKey, filePath, { onProgress, signal } = {}) {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) throw new ApsError(`${path.basename(filePath)} is not a file.`, { kind: 'validation' });
    const size = stat.size;
    const parts = Math.max(1, Math.ceil(size / PART_SIZE));
    const base = `/oss/v2/buckets/${enc(bucketKey)}/objects/${enc(objectKey)}/signeds3upload`;

    const init = await this.client.request(base, {
      query: { firstPart: 1, parts, minutesExpiration: 60 },
      signal,
    });
    if (!init || !init.uploadKey || !Array.isArray(init.urls) || init.urls.length < parts) {
      throw new ApsError('Autodesk returned an incomplete upload session.', { kind: 'http' });
    }

    const handle = await fs.promises.open(filePath, 'r');
    try {
      let done = 0;
      for (let i = 0; i < parts; i++) {
        const start = i * PART_SIZE;
        const len = Math.min(PART_SIZE, size - start);
        const buf = Buffer.alloc(len);
        if (len > 0) await handle.read(buf, 0, len, start);
        await this._putPart(init.urls[i], buf, signal);
        done += len;
        if (onProgress) onProgress(done, size);
      }
    } finally {
      await handle.close();
    }

    return this.client.request(base, {
      method: 'POST',
      body: { ossbucketKey: bucketKey, ossSourceFileObjectKey: objectKey, access: 'full', uploadKey: init.uploadKey },
      signal,
    });
  }

  async _putPart(url, buf, signal) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await this.fetchFn(url, {
          method: 'PUT',
          body: buf,
          signal: composeSignal(signal, 10 * 60 * 1000),
        });
        if (res.ok) return;
        lastErr = await errorFromResponse(res, { url: 'signed upload' });
        if (res.status < 500 && res.status !== 429) throw lastErr;
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        lastErr = e instanceof ApsError ? e : networkError(e);
        if (lastErr.status && lastErr.status < 500 && lastErr.status !== 429) throw lastErr;
      }
      await sleep(1000 * 2 ** attempt, signal);
    }
    throw lastErr;
  }
}

module.exports = { OssApi, PART_SIZE };
