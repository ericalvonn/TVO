/**
 * The seed on a staging copy (PB_ENVIRONMENT=staging). Production must still
 * refuse it, and staging must refuse a database with organizations the seed
 * didn't create.
 */
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../src/migrate.js";
import { seed, seedStaging } from "../src/seed.js";
import { dbUrl } from "./env.js";

const SCRATCH = "pb_staging_seed_test";
const SCRATCH_URL = dbUrl(SCRATCH);
const saved = { NODE_ENV: process.env.NODE_ENV, PB_ENVIRONMENT: process.env.PB_ENVIRONMENT };

function as(nodeEnv: string | undefined, where: string | undefined) {
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;
  if (where === undefined) delete process.env.PB_ENVIRONMENT;
  else process.env.PB_ENVIRONMENT = where;
}

async function sql(url: string, text: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await c.query(text, params);
  } finally {
    await c.end();
  }
}

async function scratch() {
  await sql(dbUrl("postgres"), `DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await sql(dbUrl("postgres"), `CREATE DATABASE ${SCRATCH}`);
  await migrate(SCRATCH_URL);
}

const orgCount = async (url: string) =>
  Number((await sql(url, "SELECT count(*)::int AS n FROM organizations")).rows[0].n);

beforeAll(scratch);
afterEach(() => as(saved.NODE_ENV, saved.PB_ENVIRONMENT));
afterAll(async () => {
  as(saved.NODE_ENV, saved.PB_ENVIRONMENT);
  await sql(dbUrl("postgres"), `DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
});

describe("the seed in production", () => {
  it("still refuses without the staging marker", async () => {
    as("production", undefined);
    await expect(seed(SCRATCH_URL)).rejects.toThrow(/Refusing to seed a production database/);
    as("production", "production");
    await expect(seed(SCRATCH_URL)).rejects.toThrow(/Refusing to seed a production database/);
    expect(await orgCount(SCRATCH_URL)).toBe(0);
  });

  it("the pre-deploy step does nothing without the marker", async () => {
    as("production", undefined);
    expect(await seedStaging(SCRATCH_URL)).toBe("skipped");
    expect(await orgCount(SCRATCH_URL)).toBe(0);
  });
});

describe("the seed on staging", () => {
  it("loads once into an empty database, then skips", async () => {
    as("production", "staging");
    expect(await seedStaging(SCRATCH_URL)).toBe("loaded");
    const n = await orgCount(SCRATCH_URL);
    expect(n).toBeGreaterThan(0);
    expect(await seedStaging(SCRATCH_URL)).toBe("already");
    expect(await orgCount(SCRATCH_URL)).toBe(n);
  });

  it("refuses a database holding organizations the seed didn't create", async () => {
    // The scratch database holds the seed (previous test); add one it doesn't know.
    await sql(
      SCRATCH_URL,
      `INSERT INTO organizations (slug, name, type) VALUES ('not-from-seed', 'Not From Seed', 'business')`,
    );
    as("production", "staging");
    await expect(seed(SCRATCH_URL)).rejects.toThrow(/organizations the seed didn't create/);
    // Outside production the seed still runs as before, for local development.
    as("development", undefined);
    await seed(SCRATCH_URL);
  });

  it("stops the deploy when the database has organizations but none from the seed", async () => {
    await scratch();
    await sql(
      SCRATCH_URL,
      `INSERT INTO organizations (slug, name, type) VALUES ('real-client', 'Real Client', 'business')`,
    );
    as("production", "staging");
    await expect(seedStaging(SCRATCH_URL)).rejects.toThrow(/none from the seed/);
    expect(await orgCount(SCRATCH_URL)).toBe(1);
  });
});
