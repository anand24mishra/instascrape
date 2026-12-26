import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { silentLogger } from "./logger.js";

/**
 * Persists sync progress as a JSON file. Writes go to a temp file first and
 * are then renamed over the target, so a crash mid-write never leaves a
 * truncated checkpoint behind.
 */
export class FileCheckpointStore {
  constructor(filePath, { logger = silentLogger } = {}) {
    this.filePath = filePath;
    this.logger = logger;
  }

  async load() {
    let text;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return null;
      throw err;
    }
    try {
      return JSON.parse(text);
    } catch {
      const aside = `${this.filePath}.corrupt-${Date.now()}`;
      await rename(this.filePath, aside);
      this.logger.warn("checkpoint unreadable, moved aside and starting fresh", { path: aside });
      return null;
    }
  }

  async save(state) {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2));
    await rename(tmp, this.filePath);
  }

  async clear() {
    await rm(this.filePath, { force: true });
  }
}

/** Same interface, kept in memory only (tests, or INSTAMART_CHECKPOINT_PATH=off). */
export class MemoryCheckpointStore {
  #state = null;

  async load() {
    return this.#state ? structuredClone(this.#state) : null;
  }

  async save(state) {
    this.#state = structuredClone(state);
  }

  async clear() {
    this.#state = null;
  }
}
