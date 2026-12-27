import { defineConfig } from "vitest/config";

// Named *.check.js so the parent project's `npm test` does not pick these up.
export default defineConfig({ test: { include: ["tests/**/*.check.js"], testTimeout: 40_000 } });
