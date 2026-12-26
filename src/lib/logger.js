// Minimal structured logger: one JSON object per line, written to stderr so it
// never mixes with program output on stdout.

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export function createLogger({
  level = process.env.LOG_LEVEL ?? "info",
  sink = (line) => process.stderr.write(`${line}\n`),
  base = {},
  now = () => new Date(),
} = {}) {
  const min = LEVELS[level] ?? LEVELS.info;

  const log = (lvl, msg, fields = {}) => {
    if (LEVELS[lvl] < min) return;
    sink(JSON.stringify({ ts: now().toISOString(), level: lvl, msg, ...base, ...fields }));
  };

  return {
    debug: (msg, fields) => log("debug", msg, fields),
    info: (msg, fields) => log("info", msg, fields),
    warn: (msg, fields) => log("warn", msg, fields),
    error: (msg, fields) => log("error", msg, fields),
    child: (extra) => createLogger({ level, sink, now, base: { ...base, ...extra } }),
  };
}

export const silentLogger = createLogger({ level: "silent" });
