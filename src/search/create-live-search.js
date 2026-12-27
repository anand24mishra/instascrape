import { loadInstamartConfig } from "../config/instamart.config.js";
import { DirectTransport } from "./direct-transport.js";
import { LiveSearch } from "./live-search.js";

/** Live search with the settings from the environment; `options` override them. */
export function createLiveSearch({ env = process.env, transport, fetchImpl, ...options } = {}) {
  const config = loadInstamartConfig(env);
  return new LiveSearch({
    transport:
      transport ??
      new DirectTransport({
        baseUrl: config.baseUrl,
        userAgent: config.userAgent,
        buildVersion: config.buildVersion,
        deviceId: config.deviceId,
        fetchImpl,
      }),
    ...config.live,
    ...options,
  });
}
