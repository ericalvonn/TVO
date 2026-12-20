import { cp, mkdtemp, appendFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, migrate } from "../src/migrate.js";
import { seed } from "../src/seed.js";
import { ADMIN_URL } from "./env.js";

describe("migrations", () => {
  it("re-running is a no-op", async () => {
    expect(await migrate(ADMIN_URL)).toEqual([]);
  });

  it("refuses to run when an applied migration has been edited", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "pb-mig-"));
    try {
      await cp(MIGRATIONS_DIR, dir, { recursive: true });
      await appendFile(path.join(dir, "0002_core_tables.sql"), "\n-- edited\n");
      await expect(migrate(ADMIN_URL, { dir })).rejects.toThrow(/has changed since it was applied/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("seeding twice is safe", async () => {
    await seed(ADMIN_URL);
    await seed(ADMIN_URL);
  });
});
