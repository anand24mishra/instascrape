import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileCheckpointStore } from "../src/lib/checkpoint-store.js";

describe("FileCheckpointStore", () => {
  let dir;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ckpt-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("returns null when there is no checkpoint", async () => {
    expect(await new FileCheckpointStore(join(dir, "c.json")).load()).toBeNull();
  });

  it("round-trips state and creates missing directories", async () => {
    const store = new FileCheckpointStore(join(dir, "nested", "c.json"));
    await store.save({ a: 1 });
    expect(await store.load()).toEqual({ a: 1 });
    expect(await readdir(join(dir, "nested"))).toEqual(["c.json"]); // no temp files left behind
  });

  it("moves a corrupt checkpoint aside and starts fresh", async () => {
    const file = join(dir, "c.json");
    await writeFile(file, "{not json");
    expect(await new FileCheckpointStore(file).load()).toBeNull();
    expect((await readdir(dir)).some((f) => f.startsWith("c.json.corrupt-"))).toBe(true);
  });
});
