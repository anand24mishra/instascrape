import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const flag = z.enum(["true", "false"]).default("false").transform((v) => v === "true");

const schema = z
  .object({
    CHROME_PATH: z.string().default("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    HEADLESS: flag,
    PROFILE_DIR: z.string().default(".profile"),
    STEP_TIMEOUT_MS: z.coerce.number().int().positive().default(40_000),
    LATITUDE: z.coerce.number().min(-90).max(90).default(12.9716),
    LONGITUDE: z.coerce.number().min(-180).max(180).default(77.5946),
    PROXY_ENABLED: flag,
    PROXY_SERVER: z.url({ protocol: /^https?$/ }).optional(),
    PROXY_USERNAME: z.string().default(""),
    PROXY_PASSWORD: z.string().default(""),
  })
  .refine((e) => !e.PROXY_ENABLED || e.PROXY_SERVER, { path: ["PROXY_SERVER"] });

/** Settings come from environment variables, or from this project's .env file. */
function readEnv() {
  const fromFile = {};
  dotenv.config({ path: path.join(PROJECT_ROOT, ".env"), processEnv: fromFile, quiet: true });
  return { ...fromFile, ...process.env };
}

export function loadConfig(env = readEnv()) {
  // An empty value means "not set".
  const parsed = schema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")));
  if (!parsed.success) {
    // Name the settings only: their values may be secret.
    throw new Error(`Invalid setting: ${[...new Set(parsed.error.issues.map((i) => i.path[0]))].join(", ")}`);
  }
  const e = parsed.data;
  return {
    siteUrl: "https://instamart.in",
    chromePath: e.CHROME_PATH,
    headless: e.HEADLESS,
    profileDir: path.resolve(PROJECT_ROOT, e.PROFILE_DIR),
    stepTimeoutMs: e.STEP_TIMEOUT_MS,
    settleMs: 3_000,
    searchGapMs: 10_000,
    location: { lat: e.LATITUDE, lng: e.LONGITUDE },
    proxy: e.PROXY_ENABLED
      ? { server: e.PROXY_SERVER, username: e.PROXY_USERNAME, password: e.PROXY_PASSWORD }
      : null,
  };
}
