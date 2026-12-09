import { PGlite } from "@electric-sql/pglite";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_USERS_EMPTY_STRING_COLUMNS,
  buildEmptyStringCoalesceSelectExpr,
  buildScalarJsonbSelectExpr,
  importDatasetIntoTable,
  normalizeScalarJsonbValue,
// @ts-expect-error untyped ESM script module
} from "../../../njikotrade-migration-plan/staging-import/staging_guard.mjs";
// @ts-expect-error untyped ESM script module
import { runPreImportChecks } from "../../../njikotrade-migration-plan/staging-import/pre_import_check.mjs";
// @ts-expect-error untyped ESM script module
import { runTargetImport } from "../../../njikotrade-migration-plan/target-migration/import_target.mjs";
// @ts-expect-error untyped ESM script module
import { CHART_STORAGE_POLICIES, applyOrCheckStoragePolicies } from "../../../njikotrade-migration-plan/target-migration/apply_storage_policies.mjs";
// @ts-expect-error untyped ESM script module
import { checkConnectionAndPreImport } from "../../../njikotrade-migration-plan/target-migration/check_connection_and_preimport.mjs";
import {
  REQUIRED_STORAGE_ROLLBACK_CONFIRM,
  buildStorageMigrationManifest,
  loadCheckpoint,
  loadStorageTransferPlan,
  resolveStorageConfig,
  runStorageMigration,
// @ts-expect-error untyped ESM script module
} from "../../../njikotrade-migration-plan/target-migration/migrate_storage.mjs";
import {
  isValidSupabaseKeyFormat,
  validateLocalTargetEnv,
// @ts-expect-error untyped ESM script module
} from "../../../njikotrade-migration-plan/target-migration/start_local_target.mjs";
import {
  DEFAULT_TARGET_PROJECT_REF,
  readSecretFromLocalEnvFile,
  resolveTargetDbUrl,
  validateTargetDbUrl,
  validateTargetSupabaseUrl,
// @ts-expect-error untyped ESM script module
} from "../../../njikotrade-migration-plan/target-migration/target_guard.mjs";
import { NATIVE_WEB_BRIDGE, buildNativeAuthLinks, signInWithGoogleNative } from "../native-oauth";
import { supabase } from "@/integrations/supabase/client";

describe("standalone Google OAuth (no Lovable broker)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts Supabase Google OAuth directly with the Android HTTPS bridge redirect", async () => {
    const spy = vi.spyOn(supabase.auth, "signInWithOAuth").mockResolvedValue({
      data: { provider: "google", url: "https://kzjyvqadpmjkobjdddbk.supabase.co/auth/v1/authorize" },
      error: null,
    });

    const out = await signInWithGoogleNative();
    expect(out).toEqual({});
    expect(spy).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: NATIVE_WEB_BRIDGE },
    });
  });

  it("builds app-scheme and Chrome intent links preserving tokens", () => {
    const links = buildNativeAuthLinks("acc_1", "ref_2");
    expect(links.appLink).toBe("com.njikotrade.app://auth-callback?access_token=acc_1&refresh_token=ref_2");
    expect(links.intentLink).toBe(
      "intent://auth-callback?access_token=acc_1&refresh_token=ref_2#Intent;scheme=com.njikotrade.app;package=com.njikotrade.app;end",
    );
  });

  it("removes Lovable runtime packages from package.json and app entrypoints", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
    expect(pkg.dependencies["@lovable.dev/cloud-auth-js"]).toBeUndefined();
    expect(pkg.devDependencies["@lovable.dev/vite-tanstack-config"]).toBeUndefined();
    expect(fs.existsSync(path.resolve("src/integrations/lovable/index.ts"))).toBe(false);
    expect(fs.existsSync(path.resolve("src/integrations/supabase/previewAuthStorage.ts"))).toBe(false);
    expect(fs.existsSync(path.resolve("src/lib/lovable-error-reporting.ts"))).toBe(false);
  });
});

describe("cleanup-scan-images cron auth hardening", () => {
  const origSecret = process.env.PUSH_DISPATCH_SECRET;
  const origAnon = process.env.SUPABASE_ANON_KEY;

  afterEach(() => {
    if (origSecret === undefined) delete process.env.PUSH_DISPATCH_SECRET;
    else process.env.PUSH_DISPATCH_SECRET = origSecret;
    if (origAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = origAnon;
    vi.restoreAllMocks();
  });

  it("rejects public apikey headers and requires x-dispatch-secret matching PUSH_DISPATCH_SECRET", async () => {
    process.env.PUSH_DISPATCH_SECRET = "super-secret-cron-token";
    process.env.SUPABASE_ANON_KEY = "public-anon-key";

    const { Route } = await import("@/routes/api/public/hooks/cleanup-scan-images");
    const postHandler = (Route as any).options.server.handlers.POST as (ctx: { request: Request }) => Promise<Response>;

    const resWithAnonOnly = await postHandler({
      request: new Request("https://njikotrade.com/api/public/hooks/cleanup-scan-images", {
        method: "POST",
        headers: { apikey: "public-anon-key" },
      }),
    });
    expect(resWithAnonOnly.status).toBe(401);

    const resWrongSecret = await postHandler({
      request: new Request("https://njikotrade.com/api/public/hooks/cleanup-scan-images", {
        method: "POST",
        headers: { "x-dispatch-secret": "wrong" },
      }),
    });
    expect(resWrongSecret.status).toBe(401);
  });
});

describe("target_guard & apply_storage_policies safety", () => {
  it("rejects old production, Lovable hosts, wrong target refs, pooler 6543, and insecure TLS", () => {
    expect(() =>
      validateTargetDbUrl("postgresql://postgres:pw@db.rkvpoxgtjenzxikzzvdf.supabase.co:5432/postgres"),
    ).toThrow(/old production/i);

    expect(() =>
      validateTargetDbUrl("postgresql://postgres:pw@db.otherprojectref.supabase.co:5432/postgres"),
    ).toThrow(new RegExp(DEFAULT_TARGET_PROJECT_REF));

    expect(() =>
      validateTargetDbUrl(`postgresql://postgres.${DEFAULT_TARGET_PROJECT_REF}:pw@aws-0-eu-central-1.pooler.supabase.com:6543/postgres`),
    ).toThrow(/6543/);

    expect(() =>
      validateTargetDbUrl(`postgresql://postgres:pw@db.${DEFAULT_TARGET_PROJECT_REF}.supabase.co:5432/postgres?sslmode=disable`),
    ).toThrow(/TLS/i);

    const valid = validateTargetDbUrl(`postgresql://postgres:pw@db.${DEFAULT_TARGET_PROJECT_REF}.supabase.co:5432/postgres`);
    expect(valid.port).toBe(5432);
    expect(valid.postgresOptions.ssl).toBe("require");

    expect(() => validateTargetSupabaseUrl("https://rkvpoxgtjenzxikzzvdf.supabase.co")).toThrow(/old production/i);
    expect(() => validateTargetSupabaseUrl(`http://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`)).toThrow(/HTTPS/i);
    expect(validateTargetSupabaseUrl(`https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`)).toBe(
      `https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
    );
  });

  it("detects existing storage policies cleanly and explains 42501 ownership limits clearly", async () => {
    const existingRows = CHART_STORAGE_POLICIES.map((p: { name: string; cmd: string }) => ({
      policyname: p.name,
      cmd: p.cmd,
    }));
    const mockOkSql = {
      unsafe: async () => existingRows,
      begin: async () => {},
      end: async () => {},
    };
    const res = await applyOrCheckStoragePolicies({
      execute: true,
      dbUrl: `postgresql://postgres:pw@db.${DEFAULT_TARGET_PROJECT_REF}.supabase.co:5432/postgres`,
      createSql: () => mockOkSql,
    });
    expect(res).toEqual({ ok: true, created: 0, alreadyPresent: 4 });

    const mock42501Sql = {
      unsafe: async () => [],
      begin: async (fn: (tx: { unsafe: () => Promise<never> }) => Promise<unknown>) =>
        fn({
          unsafe: async () => {
            const err = new Error("must be owner of table objects") as Error & { code?: string };
            err.code = "42501";
            throw err;
          },
        }),
      end: async () => {},
    };
    await expect(
      applyOrCheckStoragePolicies({
        execute: true,
        dbUrl: `postgresql://postgres:pw@db.${DEFAULT_TARGET_PROJECT_REF}.supabase.co:5432/postgres`,
        createSql: () => mock42501Sql,
      }),
    ).rejects.toThrow(/42501/);
  });

  it("loads NEW_SUPABASE_DB_URL from untracked local env file while rejecting old production", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "njiko-env-test-"));
    try {
      const envFile = path.join(tmpDir, ".env.migration.local");
      fs.writeFileSync(
        envFile,
        `# comment\nNEW_SUPABASE_DB_URL="postgresql://postgres.${DEFAULT_TARGET_PROJECT_REF}:secret@aws-0-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require"\n`,
        "utf8",
      );
      expect(readSecretFromLocalEnvFile("NEW_SUPABASE_DB_URL", envFile)).toContain(DEFAULT_TARGET_PROJECT_REF);
      const resolved = resolveTargetDbUrl({ env: {}, envFilePath: envFile });
      expect(resolved.port).toBe(5432);
      expect(resolved.host).toBe("aws-0-eu-central-1.pooler.supabase.com");

      fs.writeFileSync(
        envFile,
        `NEW_SUPABASE_DB_URL=postgresql://postgres:secret@db.rkvpoxgtjenzxikzzvdf.supabase.co:5432/postgres\n`,
        "utf8",
      );
      expect(() => resolveTargetDbUrl({ env: {}, envFilePath: envFile })).toThrow(/old production/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("parses storage_chart_uploads.csv.csv (name + metadata) and validates read-only preflight checks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "njiko-preflight-test-"));
    try {
      const exportDir = path.join(tmpDir, "export");
      fs.mkdirSync(exportDir, { recursive: true });
      fs.writeFileSync(path.join(exportDir, "a.csv"), "id\n00000000-0000-4000-8000-000000000001\n", "utf8");
      fs.writeFileSync(
        path.join(exportDir, "trades_reexport.csv.csv"),
        "id;image_url;trigger_proof_path;settlement_proof_path\n1;u1/chart.png;;\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(exportDir, "storage_chart_uploads.csv.csv"),
        'bucket_id;created_at;last_accessed_at;metadata;name;owner;updated_at\nchart-uploads;2026-01-01;;"{""mimetype"":""image/webp"",""size"":42}";u1/chart.png;;\n',
        "utf8",
      );

      const plan = loadStorageTransferPlan(exportDir);
      expect(plan.total).toBe(1);
      expect(plan.essentialCount).toBe(1);
      expect(plan.objects[0]).toEqual({
        path: "u1/chart.png",
        mimetype: "image/webp",
        sizeBytes: 42,
        essential: true,
      });

      const manifestPath = path.join(tmpDir, "manifest.json");
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          delimiter: ";",
          defaultInstanceId: "00000000-0000-4000-8000-000000000000",
          datasets: [
            {
              step: 1,
              table: "public.a",
              file: "a.csv",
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

      let txMode = "";
      let simulateFk = false;
      let simulateDefaultRow = false;
      const mockTx = {
        unsafe: async (q: string) => {
          if (q.includes("inet_server_port")) {
            return [
              {
                database_name: "postgres",
                db_user: "postgres",
                server_port: 5432,
                backend_pg_stat_ssl: true,
                can_insert_auth_users: true,
                can_insert_auth_identities: true,
              },
            ];
          }
          if (q.includes("OVERALL POST-SCHEMA AUDIT")) {
            return [{ check_no: "99", status: "PASS", actual: "13/13 checks PASS" }];
          }
          if (q.includes("FROM pg_policies")) {
            return CHART_STORAGE_POLICIES.map((p: { name: string; cmd: string }) => ({
              policyname: p.name,
              cmd: p.cmd,
            }));
          }
          if (q.includes("FROM \"public\".\"a\"")) return [{ count: "0" }];
          if (q.includes("FROM pg_catalog.pg_trigger")) return [];
          if (q.includes("has_instance_fk")) return [{ has_instance_fk: simulateFk }];
          if (q.includes("count(*)::int AS count FROM auth.instances")) {
            return [{ count: simulateDefaultRow ? 1 : 0 }];
          }
          if (q.includes("FROM auth.instances WHERE id")) {
            return simulateDefaultRow ? [{ id: "00000000-0000-4000-8000-000000000000" }] : [];
          }
          return [];
        },
      };
      const mockSql = {
        begin: async (modeOrFn: string | ((tx: typeof mockTx) => Promise<unknown>), maybeFn?: (tx: typeof mockTx) => Promise<unknown>) => {
          if (typeof modeOrFn === "string" && maybeFn) {
            txMode = modeOrFn;
            return maybeFn(mockTx);
          }
          return (modeOrFn as (tx: typeof mockTx) => Promise<unknown>)(mockTx);
        },
        end: async () => {},
      };

      // Case 1: No FK and empty auth.instances -> valid
      const res = await checkConnectionAndPreImport({
        exportDir,
        manifestPath,
        dbUrl: `postgresql://postgres:secret@db.${DEFAULT_TARGET_PROJECT_REF}.supabase.co:5432/postgres`,
        env: {},
        createSql: () => mockSql,
      });
      expect(txMode).toBe("read only");
      expect(res.ok).toBe(true);
      expect(res.summary.storagePolicies).toBe(4);
      expect(res.summary.emptyTargetTables).toBe(1);
      expect(res.summary.authInstances).toContain("no FK required");

      // Case 2: FK exists and default auth.instances row missing -> rejects
      simulateFk = true;
      await expect(
        checkConnectionAndPreImport({
          exportDir,
          manifestPath,
          dbUrl: `postgresql://postgres:secret@db.${DEFAULT_TARGET_PROJECT_REF}.supabase.co:5432/postgres`,
          env: {},
          createSql: () => mockSql,
        }),
      ).rejects.toThrow(/foreign key to auth\.instances/i);

      // Case 3: FK exists and default auth.instances row present -> passes
      simulateDefaultRow = true;
      const resWithFk = await checkConnectionAndPreImport({
        exportDir,
        manifestPath,
        dbUrl: `postgresql://postgres:secret@db.${DEFAULT_TARGET_PROJECT_REF}.supabase.co:5432/postgres`,
        env: {},
        createSql: () => mockSql,
      });
      expect(resWithFk.ok).toBe(true);
      expect(resWithFk.summary.authInstances).toContain("FK present");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("public.trades.flags scalar JSONB normalization", () => {
  it("preserves JSON arrays, objects, and quoted strings while converting bare scalar text into JSON strings", async () => {
    const bareTextCases = [
      "Overextended",
      "Consolidation, Liquidity Sweep, Wait for Breakout",
      "Consolidation phase",
      "CONSOLIDATION_FLAG",
      "Consolidation Zone",
      "none",
    ];

    expect(normalizeScalarJsonbValue("")).toBeNull();
    expect(normalizeScalarJsonbValue(null)).toBeNull();
    expect(normalizeScalarJsonbValue('["mtf_aligned","htf_sync"]')).toEqual(["mtf_aligned", "htf_sync"]);
    expect(normalizeScalarJsonbValue('{"bias":"bullish"}')).toEqual({ bias: "bullish" });
    expect(normalizeScalarJsonbValue('"Overextended"')).toBe("Overextended");
    for (const scalar of bareTextCases) {
      expect(normalizeScalarJsonbValue(scalar)).toBe(scalar);
    }
    expect(() => normalizeScalarJsonbValue('["unterminated')).toThrow();
    expect(() => normalizeScalarJsonbValue('{"broken":')).toThrow();

    // Verify the exact PostgreSQL SQL generated by buildScalarJsonbSelectExpr in real Postgres (PGlite)
    const pg = new PGlite();
    try {
      await pg.exec(`
        CREATE TABLE public.trades_test (
          id integer PRIMARY KEY,
          flags jsonb
        );
        CREATE TEMP TABLE _tgt_trades_test (LIKE public.trades_test EXCLUDING ALL);
        ALTER TABLE _tgt_trades_test ALTER COLUMN "flags" TYPE text;
      `);

      const testRows: Array<[number, string | null]> = [
        [1, null],
        [2, '["mtf_aligned"]'],
        [3, '{"source":"manual","note":"ok"}'],
        [4, '"Quoted Scalar"'],
        [5, "Overextended"],
        [6, "Consolidation, Liquidity Sweep, Wait for Breakout"],
        [7, "Consolidation phase"],
        [8, "CONSOLIDATION_FLAG"],
        [9, "Consolidation Zone"],
        [10, "none"],
      ];

      for (const [id, flags] of testRows) {
        await pg.query("INSERT INTO _tgt_trades_test (id, flags) VALUES ($1, $2)", [id, flags]);
      }

      const expr = buildScalarJsonbSelectExpr("flags");
      await pg.exec(`INSERT INTO public.trades_test (id, flags) SELECT "id", ${expr} FROM _tgt_trades_test`);

      const out = await pg.query<{ id: number; flags: unknown; jtype: string | null }>(
        `SELECT id, flags, jsonb_typeof(flags) AS jtype FROM public.trades_test ORDER BY id`,
      );
      expect(out.rows).toEqual([
        { id: 1, flags: null, jtype: null },
        { id: 2, flags: ["mtf_aligned"], jtype: "array" },
        { id: 3, flags: { source: "manual", note: "ok" }, jtype: "object" },
        { id: 4, flags: "Quoted Scalar", jtype: "string" },
        { id: 5, flags: "Overextended", jtype: "string" },
        { id: 6, flags: "Consolidation, Liquidity Sweep, Wait for Breakout", jtype: "string" },
        { id: 7, flags: "Consolidation phase", jtype: "string" },
        { id: 8, flags: "CONSOLIDATION_FLAG", jtype: "string" },
        { id: 9, flags: "Consolidation Zone", jtype: "string" },
        { id: 10, flags: "none", jtype: "string" },
      ]);
    } finally {
      await pg.close();
    }
  }, 30000);

  it("validates scalarJsonbTextColumns during offline preflight and rejects malformed arrays", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "njiko-flags-preflight-"));
    try {
      const exportDir = path.join(tmpDir, "export");
      fs.mkdirSync(exportDir, { recursive: true });
      const manifestPath = path.join(tmpDir, "manifest.json");
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          delimiter: ";",
          defaultInstanceId: "00000000-0000-4000-8000-000000000000",
          datasets: [
            {
              step: 1,
              table: "public.trades",
              file: "trades.csv",
              pk: ["id"],
              generatedColumns: [],
              scalarJsonbTextColumns: ["flags"],
              fks: [],
              expectedRows: 5,
              columns: ["id", "flags"],
            },
          ],
        }),
        "utf8",
      );

      fs.writeFileSync(
        path.join(exportDir, "trades.csv"),
        [
          "id;flags",
          't1;"[""mtf_aligned""]"',
          't2;"{""k"":1}"',
          't3;"""Quoted"""',
          "t4;Overextended",
          "t5;none",
        ].join("\n"),
        "utf8",
      );
      const ok = runPreImportChecks({ exportDir, manifestPath });
      expect(ok.report[0].status).toBe("OK");

      // Invalid JSON array should still fail offline validation
      fs.writeFileSync(
        path.join(exportDir, "trades.csv"),
        ["id;flags", 't1;"[broken"', "t2;", "t3;", "t4;", "t5;"].join("\n"),
        "utf8",
      );
      expect(() => runPreImportChecks({ exportDir, manifestPath })).toThrow(/Invalid JSONB\/scalar-text/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("stages scalarJsonbTextColumns tables through a text-typed temp column during import_target", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "njiko-import-flags-"));
    try {
      const exportDir = path.join(tmpDir, "export");
      fs.mkdirSync(exportDir, { recursive: true });
      fs.writeFileSync(
        path.join(exportDir, "trades.csv"),
        'id;flags\nt1;"[""mtf""]"\nt2;none\n',
        "utf8",
      );
      const manifestPath = path.join(tmpDir, "manifest.json");
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          delimiter: ";",
          defaultInstanceId: "00000000-0000-4000-8000-000000000000",
          datasets: [
            {
              step: 1,
              table: "public.trades",
              file: "trades.csv",
              pk: ["id"],
              generatedColumns: [],
              scalarJsonbTextColumns: ["flags"],
              fks: [],
              expectedRows: 2,
              columns: ["id", "flags"],
            },
          ],
        }),
        "utf8",
      );

      const executedSql: string[] = [];
      const mockTx = {
        unsafe: (q: string) => {
          executedSql.push(q);
          if (q.trim().startsWith("COPY ")) {
            return {
              writable: async () => new Writable({
                write(_chunk: unknown, _enc: unknown, cb: () => void) {
                  cb();
                },
              }),
              reject: () => {},
            };
          }
          if (q.includes("OVERALL POST-SCHEMA AUDIT")) {
            return Promise.resolve([{ check_no: "99", status: "PASS", actual: "13/13 checks PASS" }]);
          }
          if (q.includes('SELECT count(*)::bigint AS count FROM "public"."trades"')) {
            const copyDone = executedSql.some((s) => s.includes('INSERT INTO "public"."trades"'));
            return Promise.resolve([{ count: copyDone ? "2" : "0" }]);
          }
          if (q.includes("has_instance_fk")) return Promise.resolve([{ has_instance_fk: false }]);
          if (q.includes("FROM auth.instances")) return Promise.resolve([{ count: 0 }]);
          return Promise.resolve([]);
        },
      };
      const mockSql = {
        begin: async (_modeOrFn: unknown, maybeFn?: (tx: typeof mockTx) => Promise<unknown>) =>
          typeof _modeOrFn === "function"
            ? (_modeOrFn as (tx: typeof mockTx) => Promise<unknown>)(mockTx)
            : maybeFn!(mockTx),
        end: async () => {},
      };

      const res = await runTargetImport({
        execute: true,
        exportDir,
        manifestPath,
        dbUrl: `postgresql://postgres:secret@db.${DEFAULT_TARGET_PROJECT_REF}.supabase.co:5432/postgres`,
        env: {},
        createSql: () => mockSql,
      });

      expect(res.mode).toBe("execute");
      expect(res.imported).toEqual([
        { step: 1, table: "public.trades", expected: 2, actual: 2, status: "IMPORTED" },
      ]);
      expect(executedSql.some((s) => s.includes('ALTER TABLE "_tgt_public_trades" ALTER COLUMN "flags" TYPE text'))).toBe(true);
      expect(executedSql.some((s) => s.includes("ELSE to_jsonb(\"flags\") END AS \"flags\""))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("resumable storage migration, integrity, and rollback", () => {
  it("validates source/target storage URLs & keys cleanly", () => {
    expect(() =>
      resolveStorageConfig({
        sourceUrl: `https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
        sourceServiceRoleKey: "src-key",
        targetUrl: `https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
        targetServiceRoleKey: "dst-key",
      }),
    ).toThrow(/SOURCE_SUPABASE_URL/i);

    expect(() =>
      resolveStorageConfig({
        sourceUrl: "https://rkvpoxgtjenzxikzzvdf.supabase.co",
        sourceServiceRoleKey: "same-key",
        targetUrl: `https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
        targetServiceRoleKey: "same-key",
      }),
    ).toThrow(/identical/i);

    const ok = resolveStorageConfig({
      sourceServiceRoleKey: "src-secret",
      targetServiceRoleKey: "dst-secret",
      env: {},
    });
    expect(ok.sourceUrl).toBe("https://rkvpoxgtjenzxikzzvdf.supabase.co");
    expect(ok.targetUrl).toBe(`https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`);
  });

  it("builds manifest with missing refs, executes with retry + MD5 verification, resumes via checkpoint, and rolls back safely", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "njiko-storage-mig-"));
    try {
      const exportDir = path.join(tmpDir, "export");
      fs.mkdirSync(exportDir, { recursive: true });

      const payload1 = Buffer.from("image-one-bytes");
      const payload2 = Buffer.from("image-two-bytes");
      const md5_1 = crypto.createHash("md5").update(payload1).digest("hex");
      const md5_2 = crypto.createHash("md5").update(payload2).digest("hex");

      fs.writeFileSync(
        path.join(exportDir, "trades_reexport.csv.csv"),
        [
          "id;image_url;trigger_proof_path;settlement_proof_path",
          "t1;u1/one.jpg;;u1/missing_settle.jpg",
          "t2;u1/missing_img.jpg;u1/missing_trig.jpg;",
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(exportDir, "scan_jobs.csv"),
        [
          "id;status;input",
          'j1;completed;"{""image_path"":""u1/job_only.png""}"',
        ].join("\n"),
        "utf8",
      );
      const csvMeta = (etag: string, mimetype: string, size: number) =>
        `"${JSON.stringify({ cacheControl: "max-age=31536000", eTag: `"${etag}"`, mimetype, size }).replace(/"/g, '""')}"`;

      fs.writeFileSync(
        path.join(exportDir, "storage_chart_uploads.csv.csv"),
        [
          "bucket_id;created_at;last_accessed_at;metadata;name;owner;updated_at",
          `chart-uploads;2026-10-01;;${csvMeta(md5_1, "image/jpeg", payload1.length)};u1/one.jpg;u1;2026-10-01`,
          `chart-uploads;2026-10-02;;${csvMeta(md5_2, "image/png", payload2.length)};u1/job_only.png;u1;2026-10-02`,
        ].join("\n"),
        "utf8",
      );

      const manifestOut = path.join(tmpDir, "manifest.json");
      const manifest = buildStorageMigrationManifest({ exportDir, mode: "all", outputPath: manifestOut });
      expect(fs.existsSync(manifestOut)).toBe(true);
      expect(manifest.summary.selectedForTransferCount).toBe(2);
      expect(manifest.summary.essentialTradeObjectsPresent).toBe(1);
      expect(manifest.summary.scanJobOnlyObjectsPresent).toBe(1);
      expect(manifest.summary.missingFromSourceExport).toEqual({
        totalDistinctDbRefs: 3,
        tradesImageUrl: 1,
        triggerProofPath: 1,
        settlementProofPath: 1,
        scanJobOnly: 0,
        scanJobActive: 0,
      });
      expect(manifest.files[0].cacheControlSeconds).toBe("31536000");

      const checkpointPath = path.join(tmpDir, "checkpoint.local.json");
      let downloadAttemptsForOne = 0;
      const dstUploaded = new Map<string, Buffer>([["u1/preexisting.jpg", Buffer.from("keep")]]);
      const removedBatches: string[][] = [];

      const createClientFn = (url: string) => {
        void url;
        return {
          storage: {
            from: () => ({
              info: async (p: string) => {
                const existing = dstUploaded.get(p);
                return existing
                  ? { data: { size: existing.length }, error: null }
                  : { data: null, error: { message: "not found" } };
              },
              download: async (p: string) => {
                if (p === "u1/one.jpg") {
                  downloadAttemptsForOne += 1;
                  if (downloadAttemptsForOne === 1) {
                    return { data: null, error: { message: "503 upstream timeout" } };
                  }
                  return { data: new Blob([payload1]), error: null };
                }
                if (p === "u1/job_only.png") {
                  return { data: new Blob([payload2]), error: null };
                }
                return { data: null, error: { message: "Object not found" } };
              },
              upload: async (p: string, buf: Buffer) => {
                dstUploaded.set(p, buf);
                return { data: { id: p, path: p, fullPath: `chart-uploads/${p}` }, error: null };
              },
              remove: async (paths: string[]) => {
                removedBatches.push(paths);
                for (const p of paths) dstUploaded.delete(p);
                return { data: [], error: null };
              },
              createSignedUrl: async (p: string) => ({
                data: { signedUrl: `https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co/signed/${p}` },
                error: null,
              }),
            }),
          },
        };
      };

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
      try {
        const firstRun = await runStorageMigration({
          execute: true,
          mode: "all",
          exportDir,
          checkpointPath,
          sourceServiceRoleKey: "src-key",
          targetServiceRoleKey: "dst-key",
          concurrency: 1,
          backoffBaseMs: 0,
          createClientFn,
        });
        expect(downloadAttemptsForOne).toBe(2);
        expect(firstRun.transferred).toBe(2);
        expect(firstRun.failed).toEqual([]);
        expect(firstRun.signedUrlVerified).toBe(true);

        const cp = loadCheckpoint(checkpointPath);
        expect(Object.keys(cp.completed)).toEqual(["u1/one.jpg", "u1/job_only.png"]);

        // Resumed run skips both via checkpoint with zero downloads
        const resumedRun = await runStorageMigration({
          execute: true,
          mode: "all",
          exportDir,
          checkpointPath,
          sourceServiceRoleKey: "src-key",
          targetServiceRoleKey: "dst-key",
          backoffBaseMs: 0,
          createClientFn,
        });
        expect(resumedRun.resumedFromCheckpoint).toBe(2);
        expect(resumedRun.transferred).toBe(0);
        expect(downloadAttemptsForOne).toBe(2);

        // Rollback requires explicit confirmation and removes ONLY checkpoint-transferred files
        await expect(
          runStorageMigration({
            rollback: true,
            confirmRollback: "wrong",
            checkpointPath,
            targetServiceRoleKey: "dst-key",
            createClientFn,
          }),
        ).rejects.toThrow(/confirmation required/i);

        const rolledBack = await runStorageMigration({
          rollback: true,
          confirmRollback: REQUIRED_STORAGE_ROLLBACK_CONFIRM,
          checkpointPath,
          targetServiceRoleKey: "dst-key",
          createClientFn,
        });
        expect(rolledBack).toEqual({ ok: true, removedCount: 2 });
        expect(removedBatches.flat()).toEqual(["u1/one.jpg", "u1/job_only.png"]);
        expect(dstUploaded.has("u1/preexisting.jpg")).toBe(true);
      } finally {
        fetchSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("safe standalone local testing config (.env.standalone.local)", () => {
  it("validates Supabase key formats (sb_publishable_, sb_secret_, 3-part JWT) cleanly", () => {
    expect(isValidSupabaseKeyFormat("sb_publishable_abc123", "publishable")).toBe(true);
    expect(isValidSupabaseKeyFormat("sb_secret_xyz789", "service")).toBe(true);
    expect(isValidSupabaseKeyFormat("eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig_123", "publishable")).toBe(true);
    expect(isValidSupabaseKeyFormat("eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig_456", "service")).toBe(true);

    expect(isValidSupabaseKeyFormat("some prose with spaces kzjyvqadpmjkobjdddbk", "publishable")).toBe(false);
    expect(isValidSupabaseKeyFormat("sb_secret_wrong_kind", "publishable")).toBe(false);
    expect(isValidSupabaseKeyFormat("sb_publishable_wrong_kind", "service")).toBe(false);
  });

  it("rejects old production refs/keys, malformed keys, reports missing keys, and reuses migration credentials safely", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "njiko-local-env-test-"));
    try {
      const legacyEnv = path.join(tmpDir, ".env");
      const migEnv = path.join(tmpDir, ".env.migration.local");
      const standaloneEnv = path.join(tmpDir, ".env.standalone.local");

      fs.writeFileSync(
        legacyEnv,
        [
          'VITE_SUPABASE_PROJECT_ID="rkvpoxgtjenzxikzzvdf"',
          'VITE_SUPABASE_URL="https://rkvpoxgtjenzxikzzvdf.supabase.co"',
          'VITE_SUPABASE_PUBLISHABLE_KEY="sb_publishable_old_pub_key"',
        ].join("\n"),
        "utf8",
      );
      fs.writeFileSync(
        migEnv,
        [
          `NEW_SUPABASE_DB_URL=postgresql://postgres.${DEFAULT_TARGET_PROJECT_REF}:secret@aws-1-eu-north-1.pooler.supabase.com:5432/postgres?sslmode=require`,
          "NEW_SUPABASE_SERVICE_ROLE_KEY=sb_secret_reused_srv_key",
        ].join("\n"),
        "utf8",
      );

      // 1. Rejects old URL
      fs.writeFileSync(
        standaloneEnv,
        [
          "VITE_SUPABASE_PROJECT_ID=rkvpoxgtjenzxikzzvdf",
          "VITE_SUPABASE_URL=https://rkvpoxgtjenzxikzzvdf.supabase.co",
          "SUPABASE_PROJECT_ID=rkvpoxgtjenzxikzzvdf",
          "SUPABASE_URL=https://rkvpoxgtjenzxikzzvdf.supabase.co",
        ].join("\n"),
        "utf8",
      );
      expect(() =>
        validateLocalTargetEnv({ envFilePath: standaloneEnv, legacyEnvFilePath: legacyEnv, migrationEnvFilePath: migEnv }),
      ).toThrow(/old production/i);

      // 2. Rejects reusing old .env publishable key
      fs.writeFileSync(
        standaloneEnv,
        [
          `VITE_SUPABASE_PROJECT_ID=${DEFAULT_TARGET_PROJECT_REF}`,
          `VITE_SUPABASE_URL=https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
          "VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_old_pub_key",
          `SUPABASE_PROJECT_ID=${DEFAULT_TARGET_PROJECT_REF}`,
          `SUPABASE_URL=https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
          "SUPABASE_PUBLISHABLE_KEY=sb_publishable_old_pub_key",
          "SUPABASE_SERVICE_ROLE_KEY=sb_secret_new_srv_key",
        ].join("\n"),
        "utf8",
      );
      expect(() =>
        validateLocalTargetEnv({ envFilePath: standaloneEnv, legacyEnvFilePath: legacyEnv, migrationEnvFilePath: migEnv }),
      ).toThrow(/matches old production/i);

      // 2b. Rejects prose/whitespace accidentally entered instead of an API key
      fs.writeFileSync(
        standaloneEnv,
        [
          `VITE_SUPABASE_PROJECT_ID=${DEFAULT_TARGET_PROJECT_REF}`,
          `VITE_SUPABASE_URL=https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
          "VITE_SUPABASE_PUBLISHABLE_KEY=not a real supabase key",
          `SUPABASE_PROJECT_ID=${DEFAULT_TARGET_PROJECT_REF}`,
          `SUPABASE_URL=https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
          "SUPABASE_PUBLISHABLE_KEY=not a real supabase key",
          "SUPABASE_SERVICE_ROLE_KEY=sb_secret_new_srv_key",
        ].join("\n"),
        "utf8",
      );
      expect(() =>
        validateLocalTargetEnv({ envFilePath: standaloneEnv, legacyEnvFilePath: legacyEnv, migrationEnvFilePath: migEnv }),
      ).toThrow(/Invalid VITE_SUPABASE_PUBLISHABLE_KEY format/);

      // 3. Reports missing publishable key while reusing NEW_SUPABASE_SERVICE_ROLE_KEY
      fs.writeFileSync(
        standaloneEnv,
        [
          `VITE_SUPABASE_PROJECT_ID=${DEFAULT_TARGET_PROJECT_REF}`,
          `VITE_SUPABASE_URL=https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
          `SUPABASE_PROJECT_ID=${DEFAULT_TARGET_PROJECT_REF}`,
          `SUPABASE_URL=https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
        ].join("\n"),
        "utf8",
      );
      const missingRes = validateLocalTargetEnv({
        envFilePath: standaloneEnv,
        legacyEnvFilePath: legacyEnv,
        migrationEnvFilePath: migEnv,
      });
      expect(missingRes.ok).toBe(false);
      expect(missingRes.missing).toEqual(["VITE_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_PUBLISHABLE_KEY"]);
      expect(missingRes.reusedFromMigration).toEqual(["NEW_SUPABASE_SERVICE_ROLE_KEY"]);
      expect(missingRes.hasMigrationDbUrlForTarget).toBe(true);

      // 4. Passes cleanly with valid new publishable key + reused service-role key
      fs.writeFileSync(
        standaloneEnv,
        [
          `VITE_SUPABASE_PROJECT_ID=${DEFAULT_TARGET_PROJECT_REF}`,
          `VITE_SUPABASE_URL=https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
          "VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_new_target",
          `SUPABASE_PROJECT_ID=${DEFAULT_TARGET_PROJECT_REF}`,
          `SUPABASE_URL=https://${DEFAULT_TARGET_PROJECT_REF}.supabase.co`,
          "SUPABASE_PUBLISHABLE_KEY=sb_publishable_new_target",
        ].join("\n"),
        "utf8",
      );
      const okRes = validateLocalTargetEnv({
        envFilePath: standaloneEnv,
        legacyEnvFilePath: legacyEnv,
        migrationEnvFilePath: migEnv,
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.envVars.SUPABASE_SERVICE_ROLE_KEY).toBe("sb_secret_reused_srv_key");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("auth.users non-null GoTrue string normalization", () => {
  it("coalesces NULLs to empty strings for all 8 GoTrue string columns while preserving non-null values", async () => {
    expect(AUTH_USERS_EMPTY_STRING_COLUMNS).toEqual([
      "confirmation_token",
      "recovery_token",
      "email_change",
      "email_change_token_new",
      "email_change_token_current",
      "phone_change",
      "phone_change_token",
      "reauthentication_token",
    ]);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "njiko-auth-coalesce-"));
    try {
      const csvFile = "auth_users.csv";
      fs.writeFileSync(
        path.join(tmpDir, csvFile),
        "id;confirmation_token;recovery_token\nu1;;\nu2;tok_2;\n",
        "utf8",
      );

      const executedSql: string[] = [];
      const mockTx = {
        unsafe: (q: string) => {
          executedSql.push(q);
          if (q.trim().startsWith("COPY ")) {
            return {
              writable: async () =>
                new Writable({
                  write(_c: unknown, _e: unknown, cb: () => void) {
                    cb();
                  },
                }),
              reject: () => {},
            };
          }
          if (q.includes("pg_catalog.pg_attribute")) return Promise.resolve([]);
          if (q.includes("count(*)::bigint AS count")) return Promise.resolve([{ count: "2" }]);
          return Promise.resolve([]);
        },
      };

      const res = await importDatasetIntoTable(mockTx, {
        spec: {
          step: 1,
          table: "auth.users",
          file: csvFile,
          columns: [
            "id",
            "confirmed_at",
            ...AUTH_USERS_EMPTY_STRING_COLUMNS,
          ],
          generatedColumns: ["confirmed_at"],
          expectedRows: 2,
        },
        exportDir: tmpDir,
        delimiter: ";",
      });
      expect(res.status).toBe("IMPORTED");

      const insertStmt = executedSql.find((s) => s.includes('INSERT INTO "auth"."users"')) || "";
      for (const col of AUTH_USERS_EMPTY_STRING_COLUMNS) {
        expect(insertStmt).toContain(buildEmptyStringCoalesceSelectExpr(col));
      }

      // Real PGlite SQL verification
      const pg = new PGlite();
      try {
        await pg.exec(`
          CREATE TEMP TABLE _tgt_auth_users (
            id text,
            confirmation_token varchar,
            recovery_token varchar,
            email_change varchar
          );
          INSERT INTO _tgt_auth_users VALUES ('u1', NULL, NULL, NULL), ('u2', 'tok_abc', NULL, '');
        `);
        const out = await pg.query<{ id: string; confirmation_token: string; recovery_token: string; email_change: string }>(
          `SELECT "id", ${buildEmptyStringCoalesceSelectExpr("confirmation_token")}, ${buildEmptyStringCoalesceSelectExpr("recovery_token")}, ${buildEmptyStringCoalesceSelectExpr("email_change")} FROM _tgt_auth_users ORDER BY id`,
        );
        expect(out.rows).toEqual([
          { id: "u1", confirmation_token: "", recovery_token: "", email_change: "" },
          { id: "u2", confirmation_token: "tok_abc", recovery_token: "", email_change: "" },
        ]);
      } finally {
        await pg.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30000);
});
