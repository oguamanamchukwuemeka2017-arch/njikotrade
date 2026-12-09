import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex, PassThrough } from "node:stream";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error untyped ESM script module
import { runStagingImport } from "../../../njikotrade-migration-plan/staging-import/import_staging.mjs";
// @ts-expect-error untyped ESM script module
import { runStagingRollback } from "../../../njikotrade-migration-plan/staging-import/rollback_staging.mjs";
import {
  PRODUCTION_PROJECT_REF,
  REQUIRED_STAGING_RESET_CONFIRM,
  assertAllTablesEmpty,
  assertRollbackConfirmed,
  copyCsvIntoTable,
  findActiveDeferredTriggers,
  getGeneratedColumns,
  validateStagingDbUrl,
  verifyAuthInstancesCompatibility,
// @ts-expect-error untyped ESM script module
} from "../../../njikotrade-migration-plan/staging-import/staging_guard.mjs";

function pgMsg(typeChar: string, payloadBuf: Buffer) {
  const buf = Buffer.alloc(1 + 4 + payloadBuf.length);
  buf.write(typeChar, 0, 1, "ascii");
  buf.writeInt32BE(4 + payloadBuf.length, 1);
  payloadBuf.copy(buf, 5);
  return buf;
}

function pgStr(text: string) {
  return Buffer.from(`${text}\0`, "utf8");
}

function pgErrorPacket(message: string, code = "22P02") {
  const parts = Buffer.concat([
    Buffer.from("S", "ascii"),
    pgStr("ERROR"),
    Buffer.from("C", "ascii"),
    pgStr(code),
    Buffer.from("M", "ascii"),
    pgStr(message),
    Buffer.from([0]),
  ]);
  return pgMsg("E", parts);
}

function pgReady(status = "I") {
  return pgMsg("Z", Buffer.from(status, "ascii"));
}

const pglite = new PGlite();
let tmpDir = "";

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "njiko-staging-test-"));
  await pglite.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.instances (
      id uuid PRIMARY KEY
    );
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      instance_id uuid,
      email_confirmed_at timestamptz,
      phone_confirmed_at timestamptz,
      confirmed_at timestamptz GENERATED ALWAYS AS (LEAST(email_confirmed_at, phone_confirmed_at)) STORED
    );
    CREATE TABLE auth.identities (
      id uuid PRIMARY KEY,
      identity_data jsonb NOT NULL,
      email text GENERATED ALWAYS AS (lower(identity_data ->> 'email')) STORED
    );
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.ai_prompts (id uuid PRIMARY KEY);
    CREATE FUNCTION public.dummy_trg_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;
    CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.dummy_trg_fn();
  `);
}, 30000);

afterAll(async () => {
  await pglite.close();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("staging_guard production, TLS, direct-connection, and rollback checks", () => {
  it("rejects production project refs, lovable hosts, and LOVABLE_DB_MIGRATION_URL", () => {
    expect(() =>
      validateStagingDbUrl(`postgresql://postgres:secret@db.${PRODUCTION_PROJECT_REF}.supabase.co:5432/postgres?sslmode=require`),
    ).toThrow(/production/i);

    expect(() =>
      validateStagingDbUrl(`postgresql://postgres.${PRODUCTION_PROJECT_REF}:secret@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`),
    ).toThrow(/production/i);

    expect(() =>
      validateStagingDbUrl("postgresql://postgres:secret@db.staging.lovable.app:5432/postgres"),
    ).toThrow(/production/i);

    const stagingLike = "postgresql://postgres:secret@db.abcstagingref.supabase.co:5432/postgres";
    expect(() =>
      validateStagingDbUrl(stagingLike, { LOVABLE_DB_MIGRATION_URL: stagingLike }),
    ).toThrow(/LOVABLE_DB_MIGRATION_URL/);
  });

  it("enforces TLS and direct/session port 5432 (rejecting 6543, pgbouncer, and insecure sslmode)", () => {
    expect(() =>
      validateStagingDbUrl("postgresql://postgres:secret@db.abcstagingref.supabase.co:6543/postgres"),
    ).toThrow(/6543/);

    expect(() =>
      validateStagingDbUrl("postgresql://postgres:secret@db.abcstagingref.supabase.co:5432/postgres?pgbouncer=true"),
    ).toThrow(/pgbouncer/i);

    expect(() =>
      validateStagingDbUrl("postgresql://postgres:secret@db.abcstagingref.supabase.co:5432/postgres?sslmode=disable"),
    ).toThrow(/TLS/i);

    expect(() =>
      validateStagingDbUrl("postgresql://postgres:secret@db.abcstagingref.supabase.co:5432/postgres?ssl=false"),
    ).toThrow(/TLS/i);

    const ok = validateStagingDbUrl("postgresql://postgres:secret@db.abcstagingref.supabase.co:5432/postgres");
    expect(ok.port).toBe(5432);
    expect(ok.postgresOptions.ssl).toBe("require");
    expect(ok.postgresOptions.prepare).toBe(false);
  });

  it("enforces mandatory rollback confirmation and rejects production rollback even when confirmed", async () => {
    expect(() => assertRollbackConfirmed({ execute: true, confirmReset: "wrong", env: {} })).toThrow(/confirmation required/i);

    await expect(
      runStagingRollback({
        execute: true,
        confirmReset: REQUIRED_STAGING_RESET_CONFIRM,
        dbUrl: `postgresql://postgres:secret@db.${PRODUCTION_PROJECT_REF}.supabase.co:5432/postgres`,
        env: {},
      }),
    ).rejects.toThrow(/production/i);

    const executedSql: string[] = [];
    const mockTx = {
      unsafe: async (q: string) => {
        executedSql.push(q);
        return [];
      },
    };
    const mockSql = {
      begin: async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
      end: async () => {},
    };

    const res = await runStagingRollback({
      execute: true,
      confirmReset: REQUIRED_STAGING_RESET_CONFIRM,
      dbUrl: "postgresql://postgres:secret@db.abcstagingref.supabase.co:5432/postgres",
      env: {},
      createSql: () => mockSql,
    });
    expect(res.reset).toBe(true);
    expect(executedSql.some((q) => q.startsWith("TRUNCATE TABLE"))).toBe(true);
    expect(executedSql.includes("DELETE FROM auth.users")).toBe(true);
  });

  it("verifies psql scripts enforce staging_ref, prod exclusion, confirmation, and catalog/TLS checks", () => {
    const s07 = fs.readFileSync(
      path.resolve("njikotrade-migration-plan/staging-import/07_staging_import.psql"),
      "utf8",
    );
    const s08 = fs.readFileSync(
      path.resolve("njikotrade-migration-plan/staging-import/08_rollback_staging.sql"),
      "utf8",
    );
    expect(s07).toContain("staging_ref");
    expect(s07).toContain(PRODUCTION_PROJECT_REF);
    expect(s07).toContain("pg_catalog.pg_trigger");
    expect(s07).toContain("pg_catalog.pg_attribute");
    expect(s07).toContain("pg_catalog.pg_stat_ssl");
    expect(s07).toContain("pg_catalog.pg_constraint");
    expect(s07).toContain("ref.relname = 'instances'");
    expect(s08).toContain("confirm_staging_reset");
    expect(s08).toContain("YES_RESET_STAGING");
    expect(s08).toContain(PRODUCTION_PROJECT_REF);
  });
});

describe("pg_catalog trigger/generated-column detection & all-table empty check", () => {
  it("detects triggers on auth.users via pg_catalog and dynamically detects generated columns", async () => {
    const adapter = {
      unsafe: async (sqlText: string, params: unknown[] = []) => {
        const res = await pglite.query(sqlText, params);
        return res.rows;
      },
    };

    const trgs = await findActiveDeferredTriggers(adapter);
    expect(
      trgs.map((r: { schema_name: string; table_name: string; trigger_name: string }) =>
        `${r.schema_name}.${r.table_name}.${r.trigger_name}`),
    ).toEqual(["auth.users.on_auth_user_created"]);

    expect(await getGeneratedColumns(adapter, "auth.users")).toEqual(["confirmed_at"]);
    expect(await getGeneratedColumns(adapter, "auth.identities")).toEqual(["email"]);
    expect(await getGeneratedColumns(adapter, "public.profiles")).toEqual([]);
  });

  it("allows empty auth.instances when no FK exists, and enforces default row only if FK exists", async () => {
    const adapter = {
      unsafe: async (sqlText: string, params: unknown[] = []) => {
        const res = await pglite.query(sqlText, params);
        return res.rows;
      },
    };
    const defaultId = "00000000-0000-0000-0000-000000000000";

    // Case 1: No FK from auth.users -> auth.instances (table empty)
    const noFk = await verifyAuthInstancesCompatibility(adapter, defaultId);
    expect(noFk).toEqual({
      hasInstanceFk: false,
      instanceCount: 0,
      defaultInstancePresent: false,
      valid: true,
      note: "Valid (Supabase-managed auth.instances, 0 rows, no FK required)",
    });

    // Case 2: FK exists on auth.users -> auth.instances, default row missing -> must reject
    await pglite.exec(`
      ALTER TABLE auth.users
        ADD CONSTRAINT users_instance_id_fkey FOREIGN KEY (instance_id) REFERENCES auth.instances(id);
    `);
    try {
      await expect(verifyAuthInstancesCompatibility(adapter, defaultId)).rejects.toThrow(
        /foreign key to auth\.instances/i,
      );

      // Case 3: FK exists and default row present -> passes
      await pglite.exec(`INSERT INTO auth.instances (id) VALUES ('${defaultId}')`);
      const withFk = await verifyAuthInstancesCompatibility(adapter, defaultId);
      expect(withFk).toEqual({
        hasInstanceFk: true,
        instanceCount: 1,
        defaultInstancePresent: true,
        valid: true,
        note: "FK present; default auth.instances row verified",
      });
    } finally {
      await pglite.exec(`
        ALTER TABLE auth.users DROP CONSTRAINT IF EXISTS users_instance_id_fkey;
        DELETE FROM auth.instances;
      `);
    }
  });

  it("aborts if any table (not only core tables) already contains existing rows", async () => {
    await pglite.exec("INSERT INTO public.ai_prompts (id) VALUES ('00000000-0000-4000-8000-000000000099')");
    const adapter = {
      unsafe: async (sqlText: string) => (await pglite.query(sqlText)).rows,
    };

    await expect(
      assertAllTablesEmpty(adapter, [
        { table: "auth.users" },
        { table: "public.profiles" },
        { table: "public.ai_prompts" },
      ]),
    ).rejects.toThrow(/public\.ai_prompts \(1\)/);
  });

  it("aborts runStagingImport before COPY when an auxiliary table has existing rows", async () => {
    const miniDir = path.join(tmpDir, "mini-export");
    fs.mkdirSync(miniDir, { recursive: true });
    fs.writeFileSync(path.join(miniDir, "ai_prompts.csv"), "id\n00000000-0000-4000-8000-000000000001\n", "utf8");
    const miniManifest = path.join(tmpDir, "mini-manifest.json");
    fs.writeFileSync(
      miniManifest,
      JSON.stringify({
        delimiter: ";",
        defaultInstanceId: "00000000-0000-4000-8000-000000000000",
        datasets: [
          {
            step: 1,
            table: "public.ai_prompts",
            file: "ai_prompts.csv",
            pk: ["id"],
            generatedColumns: [],
            fks: [],
            expectedRows: 1,
            columns: ["id"],
          },
        ],
      }),
      "utf8",
    );

    const mockTx = {
      unsafe: async (q: string) => {
        if (q.includes("FROM \"public\".\"ai_prompts\"")) return [{ count: "4" }];
        return [];
      },
    };
    const mockSql = {
      begin: async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
      end: async () => {},
    };

    await expect(
      runStagingImport({
        execute: true,
        exportDir: miniDir,
        manifestPath: miniManifest,
        dbUrl: "postgresql://postgres:secret@db.abcstagingref.supabase.co:5432/postgres",
        env: {},
        createSql: () => mockSql,
      }),
    ).rejects.toThrow(/public\.ai_prompts \(4\)/);
  });
});

describe("COPY failure handling and transaction rollback with postgres.js", () => {
  it("rejects promptly and triggers ROLLBACK on post-CopyDone ErrorResponse without hanging", async () => {
    const csvFile = path.join(tmpDir, "bad_copy.csv");
    fs.writeFileSync(csvFile, "id\nnot-a-uuid\n", "utf8");

    const seenCommands: string[] = [];
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();

    const clientSocket = Object.assign(
      new Duplex({
        read() {},
        write(chunk, encoding, cb) {
          clientToServer.write(chunk, encoding, cb);
        },
        final(cb) {
          clientToServer.end(cb);
        },
      }),
      { setKeepAlive() {}, setNoDelay() {}, ref() {}, unref() {} },
    );
    serverToClient.on("data", (chunk) => clientSocket.push(chunk));
    serverToClient.on("end", () => clientSocket.push(null));

    let stage = "startup";
    let inCopy = false;
    let buf = Buffer.alloc(0);
    let lastPreparedSql = "";

    const sendToClient = (chunk: Buffer) => setImmediate(() => serverToClient.write(chunk));

    clientToServer.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);

      if (stage === "startup") {
        if (buf.length >= 4) {
          const len = buf.readInt32BE(0);
          if (buf.length >= len) {
            buf = buf.subarray(len);
            stage = "ready";
            sendToClient(
              Buffer.concat([
                pgMsg("R", Buffer.from([0, 0, 0, 0])),
                pgMsg("K", Buffer.from([0, 0, 0, 1, 0, 0, 0, 2])),
                pgReady("I"),
              ]),
            );
          }
        }
      }

      while (stage === "ready" && buf.length >= 5) {
        const type = String.fromCharCode(buf[0]);
        const len = buf.readInt32BE(1);
        if (buf.length < 1 + len) break;
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);

        if (type === "Q") {
          const sqlText = body.toString("utf8").replace(/\0$/, "");
          seenCommands.push(sqlText);
          if (/^begin/i.test(sqlText)) {
            sendToClient(Buffer.concat([pgMsg("C", pgStr("BEGIN")), pgReady("T")]));
          } else if (/^copy /i.test(sqlText)) {
            inCopy = true;
            sendToClient(pgMsg("G", Buffer.from([0, 0, 0])));
          } else if (/^rollback/i.test(sqlText)) {
            sendToClient(Buffer.concat([pgMsg("C", pgStr("ROLLBACK")), pgReady("I")]));
          } else {
            sendToClient(Buffer.concat([pgMsg("C", pgStr("SELECT 0")), pgReady("T")]));
          }
        } else if (type === "P") {
          const parts = body.toString("utf8").split("\0");
          lastPreparedSql = parts[1] || "";
          seenCommands.push(lastPreparedSql);
          sendToClient(pgMsg("1", Buffer.alloc(0)));
        } else if (type === "D") {
          sendToClient(Buffer.concat([pgMsg("t", Buffer.from([0, 0])), pgMsg("n", Buffer.alloc(0))]));
        } else if (type === "B") {
          sendToClient(pgMsg("2", Buffer.alloc(0)));
        } else if (type === "E") {
          const tag = /^rollback/i.test(lastPreparedSql) ? "ROLLBACK" : "SELECT 0";
          sendToClient(pgMsg("C", pgStr(tag)));
        } else if (type === "S") {
          sendToClient(pgReady(/^rollback/i.test(lastPreparedSql) ? "I" : "T"));
        } else if (type === "f") {
          throw new Error("Unexpected CopyFail ('f') sent after server exited COPY_IN");
        } else if (type === "c" && inCopy) {
          // Simulate Postgres returning an ErrorResponse AFTER CopyDone (the exact postgres.js hang case)
          inCopy = false;
          sendToClient(Buffer.concat([pgErrorPacket("invalid input syntax for type uuid"), pgReady("E")]));
        } else if (type === "X") {
          setImmediate(() => {
            serverToClient.end();
            clientSocket.destroy();
          });
        }
      }
    });

    const sql = postgres({
      socket: () => Promise.resolve(clientSocket),
      database: "postgres",
      user: "postgres",
      max: 1,
      ssl: false,
      fetch_types: false,
    } as unknown as postgres.Options<Record<string, never>>);

    try {
      await expect(
        sql.begin(async (tx) => {
          await copyCsvIntoTable(tx, '"public"."trades"', ["id"], csvFile, ";");
        }),
      ).rejects.toThrow(/invalid input syntax for type uuid/);
      expect(seenCommands.some((c) => /^rollback/i.test(c))).toBe(true);
    } finally {
      await sql.end({ timeout: 2 });
    }
  });
});
