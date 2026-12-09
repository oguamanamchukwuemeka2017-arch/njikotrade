import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { geminiChat, orderModels, resetModelHealth } from "../gemini-fetch.server";

const overloaded = () => new Response('{"error":{"code":503}}', { status: 503 });
const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 });

describe("gemini overload failover", () => {
  beforeEach(() => resetModelHealth());
  afterEach(() => vi.restoreAllMocks());

  it("moves to the next model after one overload instead of three", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: any) => {
      const m = JSON.parse(init.body).model;
      calls.push(m);
      return m === "a" ? overloaded() : ok();
    }));
    const r = await geminiChat({}, { apiKey: "k", models: ["a", "b"], attemptsPerModel: 3 });
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["a", "b"]);
  });

  it("parks a model after two overloads so later scans start on the backup", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: any) =>
      JSON.parse(init.body).model === "a" ? overloaded() : ok()));
    await geminiChat({}, { apiKey: "k", models: ["a", "b"] });
    await geminiChat({}, { apiKey: "k", models: ["a", "b"] });
    expect(orderModels(["a", "b"])).toEqual(["b", "a"]);
    expect(orderModels(["a", "b"], Date.now() + 91_000)).toEqual(["a", "b"]);
  });

  it("still retries the last remaining model 3 times", async () => {
    const f = vi.fn(async () => overloaded());
    vi.stubGlobal("fetch", f);
    const r = await geminiChat({}, { apiKey: "k", models: ["only"], attemptsPerModel: 3 });
    expect(r.ok).toBe(false);
    expect(f).toHaveBeenCalledTimes(3);
  });
});
