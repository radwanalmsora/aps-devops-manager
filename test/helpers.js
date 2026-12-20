'use strict';

/** Build a fetch mock from a list of handlers; records every call. */
function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length - 1);
  };
  fn.calls = calls;
  return fn;
}

function json(status, obj, headers = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });
}

module.exports = { mockFetch, json };
