// Test doubles: a fake clock, Response builders, and a routed fetch mock.

export function fakeClock(start = Date.parse("2026-12-21T00:00:00Z")) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    advance: (ms) => {
      t += ms;
    },
  };
}

export const json = (body, { status = 200, headers = {} } = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export const empty = (status = 200, headers = {}) => new Response("", { status, headers });

export const raw = (text, status = 200, headers = {}) => new Response(text, { status, headers });

/**
 * fetch mock driven by a handler(url: URL, callIndex) => Response | Promise<Response>.
 * Records every call and the peak number of concurrent requests.
 */
export function routedFetch(handler) {
  let active = 0;
  const mock = async (input, init) => {
    const url = new URL(String(input));
    mock.calls.push({ url, init });
    active += 1;
    mock.maxConcurrent = Math.max(mock.maxConcurrent, active);
    try {
      await Promise.resolve();
      return await handler(url, mock.calls.length - 1);
    } finally {
      active -= 1;
    }
  };
  mock.calls = [];
  mock.maxConcurrent = 0;
  return mock;
}

/** fetch mock that returns the given responses in order (factories or Responses). */
export function sequenceFetch(...responses) {
  return routedFetch((_url, i) => {
    const r = responses[Math.min(i, responses.length - 1)];
    return typeof r === "function" ? r() : r.clone();
  });
}
