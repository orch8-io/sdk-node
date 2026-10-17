import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import { Orch8Client } from "../client.js";
import type { JobDetail } from "../jobs.js";
import type { CreateInstanceResponse, Priority, TaskInstance } from "../types.js";

// Fixtures are real engine serializer output (copied from the engine's
// contracts/golden/responses). Each is served through the real client and must
// survive both as-is and with every enum-valued field replaced by "__future__"
// plus an unknown field added.

const DIR = join(__dirname, "golden", "responses");
const ENUM_KEYS = new Set(["priority", "state", "status"]);

function load(name: string): unknown {
  return JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8"));
}

function future(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((v) => future(v, key));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = future(v, k);
    out.__unknown_field__ = { added: "by a newer engine" };
    return out;
  }
  return typeof value === "string" && ENUM_KEYS.has(key) ? "__future__" : value;
}

function clientServing(body: unknown): Orch8Client {
  const fetchMock = async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  return new Orch8Client({
    baseUrl: "http://engine/api/v1",
    tenantId: "golden",
    fetch: fetchMock as unknown as typeof fetch,
    retry: false,
  });
}

const CASES: Array<[string, (c: Orch8Client) => Promise<unknown>]> = [
  ["get_sequence", (c) => c.getSequence("s")],
  ["create_instance", (c) => c.createInstance({ sequence_id: "s" })],
  ["get_instance", (c) => c.getInstance("i")],
  ["list_instances", (c) => c.listInstances()],
  ["enqueue_job", (c) => c.jobs.enqueue("noop", {})],
  ["get_job", (c) => c.jobs.get("j")],
];

describe("golden engine responses", () => {
  it("every fixture is covered", () => {
    const names = readdirSync(DIR).map((f) => f.replace(/\.json$/, "")).sort();
    // task_stats has no typed client method in this SDK.
    expect(names).toEqual([...CASES.map(([n]) => n), "task_stats"].sort());
  });

  for (const [name, call] of CASES) {
    it(`${name}: real response passes through the client`, async () => {
      const body = load(name);
      const result = await call(clientServing(body));
      expect(result).toEqual(name === "list_instances" ? (body as { items: unknown[] }).items : body);
    });

    it(`${name}: future variants and unknown fields do not break`, async () => {
      await expect(call(clientServing(future(load(name))))).resolves.toBeDefined();
    });
  }

  it("instance priority is the engine's PascalCase string, not a number", () => {
    const inst = load("get_instance") as TaskInstance;
    expect(inst.priority).toBe("High");
    expectTypeOf<TaskInstance["priority"]>().toEqualTypeOf<Priority>();
    expectTypeOf<CreateInstanceResponse["id"]>().toEqualTypeOf<string>();
    expectTypeOf<JobDetail["attempts"]>().not.toBeAny();
  });
});
