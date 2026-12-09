import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanupScanImages, deleteScanImage } from "../chart-cleanup.server";

const db = new PGlite();

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE storage.objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id text NOT NULL,
      name text NOT NULL,
      metadata jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.trades (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shared boolean NOT NULL DEFAULT false,
      gates_passed integer,
      image_url text,
      trigger_proof_path text,
      settlement_proof_path text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.scan_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      status text NOT NULL,
      input jsonb NOT NULL
    );
  `);

  await db.exec(
    readFileSync(
      new URL("../../../drizzle/migrations/0012_protect_trade_and_job_chart_objects.sql", import.meta.url),
      "utf8",
    ),
  );

  await db.exec(`
    INSERT INTO storage.objects (bucket_id, name, metadata, created_at) VALUES
      ('chart-uploads', 'u1/shared-image.png', '{"size": 100}', now() - interval '60 days'),
      ('chart-uploads', 'u1/unshared-image.png', '{"size": 200}', now() - interval '60 days'),
      ('chart-uploads', 'u1/trigger-proof.png', '{"size": 300}', now() - interval '60 days'),
      ('chart-uploads', 'u1/settlement-proof.png', '{"size": 400}', now() - interval '60 days'),
      ('chart-uploads', 'u1/queued-job.png', '{"size": 500}', now() - interval '20 minutes'),
      ('chart-uploads', 'u1/running-job.png', '{"size": 600}', now() - interval '20 minutes'),
      ('chart-uploads', 'u1/failed-job.png', '{"size": 700}', now() - interval '20 minutes'),
      ('chart-uploads', 'u1/abandoned-temp.png', '{"size": 800}', now() - interval '10 minutes'),
      ('chart-uploads', 'u1/fresh-temp.png', '{"size": 900}', now() - interval '1 minute'),
      ('other-bucket', 'u1/other-bucket.png', '{"size": 1000}', now() - interval '60 days');

    INSERT INTO public.trades (shared, gates_passed, image_url, trigger_proof_path, settlement_proof_path, created_at) VALUES
      (true, 5, 'u1/shared-image.png', NULL, NULL, now() - interval '60 days'),
      (false, 5, 'u1/unshared-image.png', 'u1/trigger-proof.png', 'u1/settlement-proof.png', now() - interval '60 days');

    INSERT INTO public.scan_jobs (status, input) VALUES
      ('queued', '{"image_path": "u1/queued-job.png"}'),
      ('running', '{"image_path": "u1/running-job.png"}'),
      ('error', '{"image_path": "u1/failed-job.png"}');
  `);
});

afterAll(async () => {
  await db.close();
});

describe("deletable_chart_objects SQL migration", () => {
  it("protects trade image_url, trigger_proof_path, settlement_proof_path, and queued/running scan_jobs while cleaning unreferenced temps", async () => {
    const res = await db.query<{ path: string; bytes: string }>(
      "SELECT path, bytes::text FROM public.deletable_chart_objects(5, 500) ORDER BY path",
    );
    expect(res.rows.map((r) => r.path)).toEqual([
      "u1/abandoned-temp.png",
      "u1/failed-job.png",
    ]);
  });
});

describe("chart-cleanup.server", () => {
  it("cleanupScanImages deletes unreferenced paths without clearing trades.image_url", async () => {
    const remove = vi.fn().mockResolvedValue({ error: null });
    const from = vi.fn(() => {
      throw new Error("trades table should not be mutated by cleanupScanImages");
    });
    const admin = {
      rpc: vi.fn().mockResolvedValue({
        data: [{ path: "u1/abandoned-temp.png", bytes: 800 }],
        error: null,
      }),
      storage: { from: vi.fn(() => ({ remove })) },
      from,
    };

    const out = await cleanupScanImages(admin, 5);
    expect(out).toEqual({ deleted: 1, bytes_freed: 800, older_than_minutes: 5 });
    expect(remove).toHaveBeenCalledWith(["u1/abandoned-temp.png"]);
    expect(from).not.toHaveBeenCalled();
  });

  it("deleteScanImage refuses to remove objects referenced by trades or active scan_jobs", async () => {
    const remove = vi.fn().mockResolvedValue({ error: null });
    const makeChain = (result: any) => ({
      select: () => makeChain(result),
      or: () => makeChain(result),
      in: () => makeChain(result),
      contains: () => makeChain(result),
      limit: () => makeChain(result),
      maybeSingle: async () => result,
    });

    const referencedByTradeAdmin = {
      rpc: vi.fn(),
      storage: { from: vi.fn(() => ({ remove })) },
      from: vi.fn((table: string) =>
        makeChain(table === "trades" ? { data: { id: "t1" }, error: null } : { data: null, error: null }),
      ),
    };
    await deleteScanImage(referencedByTradeAdmin, "u1/trigger-proof.png");
    expect(remove).not.toHaveBeenCalled();

    const referencedByJobAdmin = {
      rpc: vi.fn(),
      storage: { from: vi.fn(() => ({ remove })) },
      from: vi.fn((table: string) =>
        makeChain(table === "scan_jobs" ? { data: { id: "j1" }, error: null } : { data: null, error: null }),
      ),
    };
    await deleteScanImage(referencedByJobAdmin, "u1/queued-job.png");
    expect(remove).not.toHaveBeenCalled();

    const unreferencedAdmin = {
      rpc: vi.fn(),
      storage: { from: vi.fn(() => ({ remove })) },
      from: vi.fn(() => makeChain({ data: null, error: null })),
    };
    await deleteScanImage(unreferencedAdmin, "u1/failed-job.png");
    expect(remove).toHaveBeenCalledWith(["u1/failed-job.png"]);
  });
});
