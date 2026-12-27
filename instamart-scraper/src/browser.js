import { randomUUID } from "node:crypto";
import { chromium } from "patchright-core";

/** Playwright's proxy options. "{session}" becomes a new id, so one browser keeps one IP address. */
export function proxyOptions(proxy, sessionId = randomUUID().slice(0, 8)) {
  if (!proxy) return undefined;
  const { server, username, password } = proxy;
  return username ? { server, username: username.replace("{session}", sessionId), password } : { server };
}

/** Start Chrome at the given location, through the proxy if there is one. The caller closes it. */
export async function launchBrowser(config) {
  const context = await chromium.launchPersistentContext(config.profileDir, {
    executablePath: config.chromePath,
    headless: config.headless,
    viewport: null, // use the real window size
    geolocation: { latitude: config.location.lat, longitude: config.location.lng, accuracy: 10 },
    permissions: ["geolocation"],
    proxy: proxyOptions(config.proxy),
  });
  context.setDefaultTimeout(config.stepTimeoutMs);
  return context;
}

/** Where the outside world sees this browser: { ip, city, country, org }, or null if the lookup fails. */
export async function lookUpExitIp(context) {
  try {
    const response = await context.request.get("https://ipinfo.io/json", { timeout: 15_000 });
    return response.ok() ? await response.json() : null;
  } catch {
    return null;
  }
}
