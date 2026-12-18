import test from "node:test";
import assert from "node:assert/strict";
import { AxiosError, type AxiosRequestConfig, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import {
  checkResourceCustomFieldKeys,
  checkStatusTransitions,
  checkWorkItemEnumFields,
  checkWorkItemsEnumFields,
  checkWorkItemUserReferences,
  invalidateWorkItemOptions,
  MAX_CACHE_ENTRIES,
  MAX_STATUS_LOOKUPS,
  _userExistsCache,
  type StatusGuardTarget,
} from "../src/guards.js";

// Behavioural tests aimed at the surviving mutants of the guards module. Every
// request goes through an injected httpClient; time-sensitive cases freeze
// Date.now() via node:test mocks, which are restored automatically.

const base = "https://polarion.example.test/polarion/rest/v1";
const ctx = { baseUrl: base, headers: {}, rejectUnauthorized: true };

type Reply = { status?: number; data?: unknown; error?: Error };
type Route = (url: string, config: AxiosRequestConfig) => Reply | undefined;

function httpError(status: number, data: unknown = {}): AxiosError {
  return new AxiosError(`Request failed with status code ${status}`, "ERR_BAD_REQUEST", undefined, undefined, {
    status,
    statusText: "",
    headers: {},
    config: {} as InternalAxiosRequestConfig,
    data,
  } as AxiosResponse);
}

/** Scripted HTTP fake: `route` returns the reply for a URL; an unscripted request throws so it cannot pass silently. */
function fake(route: Route) {
  const calls: AxiosRequestConfig[] = [];
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    calls.push(config);
    const url = String(config.url);
    const reply = route(url, config);
    if (!reply) throw new Error(`unexpected request ${String(config.method)} ${url}`);
    if (reply.error) throw reply.error;
    if (reply.status !== undefined && reply.status >= 400) throw httpError(reply.status, reply.data);
    return { data: reply.data, status: reply.status ?? 200, statusText: "OK", headers: {}, config: {} as InternalAxiosRequestConfig };
  };
  return {
    calls,
    urls: () => calls.map((c) => String(c.url)),
    opts: { minIntervalMs: 0, initialBackoffMs: 0, postMutationDelayMs: 0, maxRetries: 0, httpClient },
  };
}

/** Options endpoints (instance- or type-scoped) answer with the same body. */
function optionsServer(entries: unknown) {
  return fake((url) => (url.includes("/actions/getAvailableOptions") ? { data: { data: entries } } : undefined));
}

/** Metadata endpoints (any scope) answer with the given attribute map. */
function metaFor(attributes: Record<string, unknown>) {
  return fake((url) => (url.endsWith("/actions/getFieldsMetadata") ? { data: { data: { attributes } } } : undefined));
}

// ---------------------------------------------------------------------------
// Status transitions
// ---------------------------------------------------------------------------

const SUFFIX =
  " Direct status writes skip transitions, conditions, functions and cleared fields and are only allowed through the admin override MCP_ALLOW_DIRECT_STATUS_WRITE=true.";
const statusTarget: StatusGuardTarget = { resource: "workitem", projectId: "P", id: "W", status: "done" };
const statusReason = (current: string, detail: string, id = "W") =>
  `Status write refused: ${id}, current status ${current}, requested status done. ${detail}${SUFFIX}`;
const statusRead = (status: unknown): Route => () => ({ data: { data: { attributes: { status } } } });

test("status: exactly MAX_STATUS_LOOKUPS targets are checked", async () => {
  const f = fake(statusRead("done"));
  const targets = Array.from({ length: MAX_STATUS_LOOKUPS }, (_, i) => ({ ...statusTarget, id: `W${i}` }));
  assert.deepEqual(await checkStatusTransitions(targets, ctx, f.opts), { ok: true });
  assert.equal(f.calls.length, MAX_STATUS_LOOKUPS);
});

test("status: one target over the cap is refused before any request, with the exact text", async () => {
  const f = fake(() => undefined);
  const targets = Array.from({ length: MAX_STATUS_LOOKUPS + 1 }, (_, i) => ({ ...statusTarget, id: `W${i}` }));
  assert.deepEqual(await checkStatusTransitions(targets, ctx, f.opts), {
    ok: false,
    reason: statusReason(
      "unknown",
      `Count ${MAX_STATUS_LOOKUPS + 1} exceeds cap ${MAX_STATUS_LOOKUPS}; split the request or use workflowAction.`,
      "W0",
    ),
  });
  assert.equal(f.calls.length, 0);
});

test("status: an unchanged status needs one GET of the status field only", async () => {
  const f = fake(statusRead("done"));
  assert.deepEqual(await checkStatusTransitions([statusTarget], ctx, f.opts), { ok: true });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, "GET");
  assert.deepEqual(f.calls[0].params, { "fields[workitems]": "status" });
  assert.equal(f.urls()[0], `${base}/projects/P/workitems/W`);
});

test("status: a current-status read without a string status is an unexpected shape", async () => {
  const bodies: unknown[] = [{}, { data: {} }, { data: { attributes: {} } }, { data: { attributes: { status: 7 } } }, undefined];
  for (const body of bodies) {
    const f = fake(() => ({ data: body }));
    assert.deepEqual(await checkStatusTransitions([statusTarget], ctx, f.opts), {
      ok: false,
      reason: statusReason("unknown", "Workflow validation failed: Unexpected current status response shape."),
    });
    assert.equal(f.calls.length, 1);
  }
});

test("status: a workflow-action response that is not a valid action list is an unexpected shape", async () => {
  const bodies: unknown[] = [
    undefined,
    {},
    { data: "x" },
    { data: [null] },
    { data: ["str"] },
    { data: [{ nativeActionId: 1, targetStatus: "done" }] },
    { data: [{ nativeActionId: "finish", targetStatus: 5 }] },
    { data: [{ nativeActionId: "finish", targetStatus: "done", available: "yes" }] },
    { data: [{ nativeActionId: "finish", targetStatus: "done" }, null] },
  ];
  for (const body of bodies) {
    const f = fake((url) => (url.endsWith("/actions/getWorkflowActions") ? { data: body } : { data: { data: { attributes: { status: "open" } } } }));
    assert.deepEqual(await checkStatusTransitions([statusTarget], ctx, f.opts), {
      ok: false,
      reason: statusReason("open", "Workflow validation failed: Unexpected workflow actions response shape."),
    });
  }
});

test("status: an available action without requiredFields recommends an empty list; lookup is a GET with page size 100", async () => {
  const f = fake((url) =>
    url.endsWith("/actions/getWorkflowActions")
      ? { data: { data: [{ nativeActionId: "finish", targetStatus: "done" }] } }
      : { data: { data: { attributes: { status: "open" } } } },
  );
  assert.deepEqual(await checkStatusTransitions([statusTarget], ctx, f.opts), {
    ok: false,
    reason: statusReason("open", "Use workflowAction=finish (requiredFields: []).") ,
  });
  assert.equal(f.urls()[1], `${base}/projects/P/workitems/W/actions/getWorkflowActions`);
  assert.equal(f.calls[1].method, "GET");
  assert.deepEqual(f.calls[1].params, { "page[size]": 100 });
});

test("status: available matching actions are listed with their required fields", async () => {
  const f = fake((url) =>
    url.endsWith("/actions/getWorkflowActions")
      ? {
          data: {
            data: [
              { nativeActionId: "finish", targetStatus: "done", available: true, requiredFields: ["resolution", "severity"] },
              { nativeActionId: "close", targetStatus: "done" },
            ],
          },
        }
      : { data: { data: { attributes: { status: "open" } } } },
  );
  assert.deepEqual(await checkStatusTransitions([statusTarget], ctx, f.opts), {
    ok: false,
    reason: statusReason(
      "open",
      'Use workflowAction=finish (requiredFields: ["resolution","severity"]), workflowAction=close (requiredFields: []).',
    ),
  });
});

test("status: unavailable matching actions list their id and reason exactly", async () => {
  const f = fake((url) =>
    url.endsWith("/actions/getWorkflowActions")
      ? { data: { data: [{ nativeActionId: "finish", targetStatus: "done", available: false, unavailableReason: "blocked" }] } }
      : { data: { data: { attributes: { status: "open" } } } },
  );
  assert.deepEqual(await checkStatusTransitions([statusTarget], ctx, f.opts), {
    ok: false,
    reason: statusReason("open", 'Unavailable actions: [{"nativeActionId":"finish","unavailableReason":"blocked"}].'),
  });
});

test("status: with no matching action, every action is listed with its fields", async () => {
  const f = fake((url) =>
    url.endsWith("/actions/getWorkflowActions")
      ? {
          data: {
            data: [
              { nativeActionId: "start", targetStatus: "open", available: true, requiredFields: [] },
              { nativeActionId: "reopen", targetStatus: "open", available: false, unavailableReason: "x" },
            ],
          },
        }
      : { data: { data: { attributes: { status: "open" } } } },
  );
  assert.deepEqual(await checkStatusTransitions([statusTarget], ctx, f.opts), {
    ok: false,
    reason: statusReason(
      "open",
      'Workflow actions: [{"nativeActionId":"start","targetStatus":"open","available":true,"requiredFields":[]},{"nativeActionId":"reopen","targetStatus":"open","available":false,"unavailableReason":"x"}].',
    ),
  });
});

test("status: a failing workflow lookup names the known current status", async () => {
  const f = fake((url) => (url.endsWith("/actions/getWorkflowActions") ? { status: 500, data: {} } : { data: { data: { attributes: { status: "open" } } } }));
  const result = await checkStatusTransitions([statusTarget], ctx, f.opts);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /^Status write refused: W, current status open, requested status done\. Workflow validation failed: Polarion refused the request \(HTTP 500\)/);
});

// ---------------------------------------------------------------------------
// Enumeration options
// ---------------------------------------------------------------------------

test("enum: empty standard values are skipped without any request", async () => {
  const f = fake(() => undefined);
  assert.deepEqual(await checkWorkItemsEnumFields([{ projectId: "P", workItemId: "W11", attributes: { status: "", severity: "" } }], ctx, f.opts), { ok: true });
  assert.equal(f.calls.length, 0);
});

test("enum: the label hint trims both the option label and the submitted value", async () => {
  const f = optionsServer([{ id: "o1", name: " Open " }]);
  assert.deepEqual(await checkWorkItemEnumFields("P", "W12", { status: " open " }, ctx, f.opts), {
    ok: false,
    reason: "'status' value ' open ' is the label of option 'o1' for Work Item P/W12; send the option id 'o1'. Valid options: o1.",
  });
});

test("enum: a non-matching label gives the generic hint, and a shared label gives no id guess", async () => {
  const one = optionsServer([{ id: "o1", name: "Open" }]);
  assert.deepEqual(await checkWorkItemEnumFields("P", "W13", { status: "bogus" }, ctx, one.opts), {
    ok: false,
    reason: "'status' value 'bogus' is not a valid option for Work Item P/W13. Valid options: o1.",
  });
  const dup = optionsServer([
    { id: "o1", name: "Open" },
    { id: "o2", name: "open" },
  ]);
  assert.deepEqual(await checkWorkItemEnumFields("P", "W13b", { status: "OPEN" }, ctx, dup.opts), {
    ok: false,
    reason: "'status' value 'OPEN' is not a valid option for Work Item P/W13b. Valid options: o1, o2.",
  });
});

test("enum: an entry without an id does not count as a label match", async () => {
  const f = optionsServer([{ id: "o1", name: "Open" }, { name: "Open" }]);
  assert.deepEqual(await checkWorkItemEnumFields("P", "W14", { status: "Open" }, ctx, f.opts), {
    ok: false,
    reason: "'status' value 'Open' is the label of option 'o1' for Work Item P/W14; send the option id 'o1'. Valid options: o1.",
  });
});

test("enum: null and non-string option ids are dropped from the valid list", async () => {
  const f = optionsServer([null, { id: "o1" }, { id: 42 }, {}]);
  assert.deepEqual(await checkWorkItemEnumFields("P", "W15", { status: "o1" }, ctx, f.opts), { ok: true });
  assert.deepEqual(await checkWorkItemEnumFields("P", "W15b", { status: "x" }, ctx, f.opts), {
    ok: false,
    reason: "'status' value 'x' is not a valid option for Work Item P/W15b. Valid options: o1.",
  });
});

test("enum: missing or empty option data reports that no options were returned", async () => {
  const bodies: unknown[] = [undefined, null, {}, { data: [] }];
  for (const [i, body] of bodies.entries()) {
    const f = fake((url) => (url.includes("/actions/getAvailableOptions") ? { data: body } : undefined));
    assert.deepEqual(await checkWorkItemEnumFields("P", `W16-${i}`, { status: "open" }, ctx, f.opts), {
      ok: false,
      reason: `'status' value 'open' is not a valid option for Work Item P/W16-${i}. Valid options: (none returned -- this field may not be a validated enumeration).`,
    });
  }
});

test("enum: the instance-scoped options request carries the paging parameters", async () => {
  const f = optionsServer([{ id: "open" }]);
  assert.deepEqual(await checkWorkItemEnumFields("P", "W17", { status: "open" }, ctx, f.opts), { ok: true });
  assert.equal(f.urls()[0], `${base}/projects/P/workitems/W17/fields/status/actions/getAvailableOptions`);
  assert.equal(f.calls[0].method, "GET");
  assert.deepEqual(f.calls[0].params, { "page[size]": 100, "page[number]": 1 });
});

test("enum: type-scoped options are cached per type, not shared between types", async () => {
  const f = fake((url, config) => {
    if (!url.endsWith("/workitems/fields/status/actions/getAvailableOptions")) return undefined;
    const type = (config.params as { type: string }).type;
    return { data: { data: type === "task" ? [{ id: "open" }] : [{ id: "done" }] } };
  });
  assert.deepEqual(await checkWorkItemsEnumFields([{ projectId: "P18", type: "task", attributes: { status: "open" } }], ctx, f.opts), { ok: true });
  assert.deepEqual(await checkWorkItemsEnumFields([{ projectId: "P18", type: "defect", attributes: { status: "done" } }], ctx, f.opts), { ok: true });
  assert.deepEqual(f.calls.map((c) => (c.params as { type: string }).type), ["task", "defect"]);
});

test("enum: cached options are reused within the TTL and refetched once it has passed", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = optionsServer([{ id: "open" }]);
  const run = () => checkWorkItemEnumFields("P", "W19", { status: "open" }, ctx, f.opts, 1000);
  assert.deepEqual(await run(), { ok: true });
  assert.equal(f.calls.length, 1);
  now += 999;
  assert.deepEqual(await run(), { ok: true });
  assert.equal(f.calls.length, 1);
  now += 1;
  assert.deepEqual(await run(), { ok: true });
  assert.equal(f.calls.length, 2);
});

test("enum: invalidation forgets only the named work item", async () => {
  const f = optionsServer([{ id: "open" }]);
  const w7 = () => checkWorkItemEnumFields("P20", "W7", { status: "open" }, ctx, f.opts);
  const w70 = () => checkWorkItemEnumFields("P20", "W70", { status: "open" }, ctx, f.opts);
  await w7();
  await w70();
  assert.equal(f.calls.length, 2);
  invalidateWorkItemOptions("P20", "W7");
  await w7();
  assert.equal(f.calls.length, 3);
  await w70();
  assert.equal(f.calls.length, 3);
});

test("enum: a network error refuses the write with the exact retry guidance", async () => {
  const f = fake(() => ({ error: new Error("network down") }));
  assert.deepEqual(await checkWorkItemEnumFields("P21", "W21", { severity: "critical" }, ctx, f.opts), {
    ok: false,
    reason:
      "Cannot validate 'severity' options for Work Item P21/W21: network down. Refusing the write -- an unvalidated enum value can persist as a silent, invisible ghost. Retry once Polarion is reachable, or omit 'severity' from this write.",
  });
});

// ---------------------------------------------------------------------------
// Custom enumeration fields (metadata-driven)
// ---------------------------------------------------------------------------

const customMeta = {
  category: { type: { kind: "enumeration" } },
  note: { type: { kind: "text" } },
  extra: {},
};

function customServer() {
  return fake((url) => {
    if (url.endsWith("/actions/getFieldsMetadata")) return { data: { data: { attributes: customMeta } } };
    if (url.includes("/actions/getAvailableOptions")) return { data: { data: [{ id: "a" }, { id: "b" }] } };
    return undefined;
  });
}

test("custom enum: a mixed-type list is not validated, and metadata without a type is skipped", async () => {
  const f = customServer();
  assert.deepEqual(await checkWorkItemsEnumFields([{ projectId: "P22", workItemId: "W22", attributes: { category: ["a", 5] } }], ctx, f.opts), { ok: true });
  assert.equal(f.urls().filter((u) => u.includes("getAvailableOptions")).length, 0);
  assert.deepEqual(await checkWorkItemsEnumFields([{ projectId: "P22", workItemId: "W22c", attributes: { note: "hi", extra: {} } }], ctx, f.opts), { ok: true });
  assert.equal(f.urls().filter((u) => u.includes("getAvailableOptions")).length, 0);
});

test("custom enum: an all-string list is validated value by value", async () => {
  const f = customServer();
  assert.deepEqual(await checkWorkItemsEnumFields([{ projectId: "P22", workItemId: "W22B", attributes: { category: ["a", "zzz"] } }], ctx, f.opts), {
    ok: false,
    reason: "'category' value 'zzz' is not a valid option for Work Item P22/W22B. Valid options: a, b.",
  });
});

test("custom enum: a create resolves metadata project- and type-scoped and validates with the type", async () => {
  const f = customServer();
  assert.deepEqual(await checkWorkItemsEnumFields([{ projectId: "P23", type: "task", attributes: { category: "a" } }], ctx, f.opts), { ok: true });
  assert.equal(f.urls()[0], `${base}/projects/P23/actions/getFieldsMetadata`);
  assert.deepEqual(f.calls[0].params, { resourceType: "workitems", targetType: "task" });
  assert.equal(f.urls()[1], `${base}/projects/P23/workitems/fields/category/actions/getAvailableOptions`);
  assert.equal((f.calls[1].params as { type: string }).type, "task");
});

// ---------------------------------------------------------------------------
// Type-scoped fallback for instances on Polarion without the instance endpoint
// ---------------------------------------------------------------------------

test("fallback: an instance 404 falls back to the type-scoped endpoint with the item's type", async () => {
  const f = fake((url) => {
    if (url.endsWith("/workitems/W24/fields/status/actions/getAvailableOptions")) return { status: 404 };
    if (url === `${base}/projects/P24/workitems/W24`) return { data: { data: { attributes: { type: "task" } } } };
    if (url === `${base}/projects/P24/workitems/fields/status/actions/getAvailableOptions`) return { data: { data: [{ id: "open" }] } };
    return undefined;
  });
  assert.deepEqual(await checkWorkItemEnumFields("P24", "W24", { status: "open" }, ctx, f.opts), { ok: true });
  assert.equal(f.calls[1].method, "GET");
  assert.deepEqual(f.calls[1].params, { "fields[workitems]": "type" });
  assert.equal(f.calls[2].method, "GET");
  assert.deepEqual(f.calls[2].params, { type: "task", "page[size]": 100, "page[number]": 1 });
});

test("fallback: a type that cannot be resolved refuses with the original 404, never the type-scoped request", async () => {
  const bodies: unknown[] = [{ data: { attributes: {} } }, { data: { attributes: { type: 5 } } }, { data: { attributes: { type: "" } } }];
  for (const [i, body] of bodies.entries()) {
    const id = `W25-${i}`;
    const f = fake((url) => {
      if (url.endsWith(`/workitems/${id}/fields/status/actions/getAvailableOptions`)) return { status: 404 };
      if (url === `${base}/projects/P25/workitems/${id}`) return { data: body };
      if (url.includes("/workitems/fields/")) return { data: { data: [{ id: "open" }] } };
      return undefined;
    });
    const result = await checkWorkItemEnumFields("P25", id, { status: "open" }, ctx, f.opts);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, new RegExp(`^Cannot validate 'status' options for Work Item P25/${id}: Polarion refused the request \\(HTTP 404\\).*Refusing the write`));
    assert.equal(f.urls().some((u) => u.includes("/workitems/fields/")), false);
  }
});

test("fallback: a 404 on a later option page is not retried through the type-scoped endpoint", async () => {
  const f = fake((url, config) => {
    if (!url.endsWith("/workitems/W26/fields/status/actions/getAvailableOptions")) return undefined;
    return (config.params as { "page[number]": number })["page[number]"] === 1
      ? { data: { data: [{ id: "open" }], links: { next: "more" } } }
      : { status: 404 };
  });
  const result = await checkWorkItemEnumFields("P26", "W26", { status: "open" }, ctx, f.opts);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /^Cannot validate 'status' options for Work Item P26\/W26: Polarion refused the request \(HTTP 404\)/);
  assert.equal(f.urls().some((u) => u.includes("/workitems/fields/")), false);
});

test("fallback: a 500 or a non-HTTP failure on the instance endpoint is refused, not retried", async () => {
  const cases = [
    { reply: { error: new Error("socket hang up") } as Reply, detail: "socket hang up" },
    { reply: { status: 500 } as Reply, detail: "Polarion refused the request (HTTP 500)" },
  ];
  for (const { reply, detail } of cases) {
    const f = fake((url) => {
      if (url.endsWith("/workitems/W27/fields/status/actions/getAvailableOptions")) return reply;
      if (url === `${base}/projects/P27/workitems/W27`) return { data: { data: { attributes: { type: "task" } } } };
      if (url.includes("/workitems/fields/")) return { data: { data: [{ id: "open" }] } };
      return undefined;
    });
    const result = await checkWorkItemEnumFields("P27", "W27", { status: "open" }, ctx, f.opts);
    assert.equal(result.ok, false);
    if (!result.ok) assert.ok(result.reason.startsWith(`Cannot validate 'status' options for Work Item P27/W27: ${detail}`), result.reason);
    assert.equal(f.urls().some((u) => u.includes("/workitems/fields/")), false);
  }
});

test("fallback: an error with no HTTP response is reported by its message, not a property crash", async () => {
  const f = fake((url) => (url.endsWith("/workitems/W28/fields/status/actions/getAvailableOptions") ? { error: new AxiosError("timeout of 1000ms exceeded", "ECONNABORTED") } : undefined));
  const result = await checkWorkItemEnumFields("P28", "W28", { status: "open" }, ctx, f.opts);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.reason, /^Cannot validate 'status' options for Work Item P28\/W28: .*timeout of 1000ms exceeded/);
    assert.doesNotMatch(result.reason, /Cannot read/);
  }
  assert.equal(f.calls.length, 1);
});

test("fallback: a 404 for a new item is not treated as a missing work item", async () => {
  const f = fake((url) => (url === `${base}/projects/P29/workitems/fields/status/actions/getAvailableOptions` ? { status: 404 } : undefined));
  const result = await checkWorkItemsEnumFields([{ projectId: "P29", type: "task", attributes: { status: "open" } }], ctx, f.opts);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /^Cannot validate 'status' options for a new 'task' Work Item in P29: Polarion refused the request \(HTTP 404\)/);
  assert.equal(f.calls.length, 1);
});

test("fallback: the resolved type is looked up per work item, not shared between items", async () => {
  const f = fake((url, config) => {
    if (url.endsWith("/workitems/W30a/fields/status/actions/getAvailableOptions") || url.endsWith("/workitems/W30b/fields/status/actions/getAvailableOptions")) return { status: 404 };
    if (url === `${base}/projects/P30/workitems/W30a`) return { data: { data: { attributes: { type: "task" } } } };
    if (url === `${base}/projects/P30/workitems/W30b`) return { data: { data: { attributes: { type: "defect" } } } };
    if (url === `${base}/projects/P30/workitems/fields/status/actions/getAvailableOptions`) {
      return { data: { data: (config.params as { type: string }).type === "task" ? [{ id: "open" }] : [{ id: "done" }] } };
    }
    return undefined;
  });
  assert.deepEqual(await checkWorkItemEnumFields("P30", "W30a", { status: "open" }, ctx, f.opts), { ok: true });
  assert.deepEqual(await checkWorkItemEnumFields("P30", "W30b", { status: "done" }, ctx, f.opts), { ok: true });
});

test("fallback: the type is looked up once for several fields of the same item", async () => {
  const f = fake((url) => {
    if (url.includes("/workitems/W31/fields/")) return { status: 404 };
    if (url === `${base}/projects/P31/workitems/W31`) return { data: { data: { attributes: { type: "task" } } } };
    if (url.includes("/workitems/fields/")) return { data: { data: [{ id: "open" }, { id: "high" }] } };
    return undefined;
  });
  assert.deepEqual(await checkWorkItemsEnumFields([{ projectId: "P31", workItemId: "W31", attributes: { status: "open", severity: "high" } }], ctx, f.opts), { ok: true });
  assert.equal(f.urls().filter((u) => u === `${base}/projects/P31/workitems/W31`).length, 1);
});

test("fallback: the resolved type expires with the cache TTL", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = fake((url) => {
    if (url.includes("/workitems/W32/fields/")) return { status: 404 };
    if (url === `${base}/projects/P32/workitems/W32`) return { data: { data: { attributes: { type: "task" } } } };
    if (url.includes("/workitems/fields/")) return { data: { data: [{ id: "open" }] } };
    return undefined;
  });
  const run = () => checkWorkItemEnumFields("P32", "W32", { status: "open" }, ctx, f.opts, 1000);
  const typeLookups = () => f.urls().filter((u) => u === `${base}/projects/P32/workitems/W32`).length;
  assert.deepEqual(await run(), { ok: true });
  assert.equal(typeLookups(), 1);
  now += 999;
  assert.deepEqual(await run(), { ok: true });
  assert.equal(typeLookups(), 1);
  now += 1;
  assert.deepEqual(await run(), { ok: true });
  assert.equal(typeLookups(), 2);
});

// ---------------------------------------------------------------------------
// Custom field keys
// ---------------------------------------------------------------------------

test("keys: an unknown key lists the other custom field ids, excluding standard ones", async () => {
  const f = metaFor({ title: {}, myField: {}, other: {} });
  assert.deepEqual(
    await checkResourceCustomFieldKeys(
      { resourceType: "workitems", attributes: { title: "x", bogus: 1, myField: 2 }, scopeLabel: "Work Item P33/W33", instancePath: "/projects/P33/workitems/W33" },
      ctx,
      f.opts,
    ),
    { ok: false, reason: "Unknown field key(s) bogus for Work Item P33/W33, not defined for this type. Other field ids this type has: myField, other." },
  );
});

test("keys: with no other custom fields the unknown-key refusal says (none)", async () => {
  const f = metaFor({ title: {} });
  assert.deepEqual(
    await checkResourceCustomFieldKeys(
      { resourceType: "workitems", attributes: { bogus: 1 }, scopeLabel: "Work Item P33/W33b", instancePath: "/projects/P33/workitems/W33b" },
      ctx,
      f.opts,
    ),
    { ok: false, reason: "Unknown field key(s) bogus for Work Item P33/W33b, not defined for this type. Other field ids this type has: (none)." },
  );
});

test("keys: an empty metadata answer refuses with the exact message, for an object or a missing body", async () => {
  const bodies: unknown[] = [{}, undefined, { data: {} }];
  for (const body of bodies) {
    const f = fake((url) => (url.endsWith("/actions/getFieldsMetadata") ? { data: body } : undefined));
    assert.deepEqual(
      await checkResourceCustomFieldKeys(
        { resourceType: "collections", attributes: { myA: 1, myB: 2 }, scopeLabel: "Collection 'P34'", projectId: "P34" },
        ctx,
        f.opts,
      ),
      {
        ok: false,
        reason:
          "Cannot verify custom field keys (myA, myB) for Collection 'P34': the field metadata lookup returned no fields. Refusing the write -- an unknown key persists silently, invisible to the UI. Ask the user to confirm these field ids exist for this type.",
      },
    );
  }
});

test("keys: a project-scope 404 gets the version hint; a failure with no response gets the retry hint", async () => {
  const notFound = fake(() => ({ status: 404 }));
  const r1 = await checkResourceCustomFieldKeys(
    { resourceType: "workitems", attributes: { myField: 1 }, scopeLabel: "a new 'task' Work Item in P35", projectId: "P35", type: "task" },
    ctx,
    notFound.opts,
  );
  assert.equal(r1.ok, false);
  if (!r1.ok) {
    assert.match(r1.reason, /^Cannot validate custom field keys for a new 'task' Work Item in P35: Polarion refused the request \(HTTP 404\)/);
    assert.match(r1.reason, /this Polarion has no field metadata endpoint \(2506 and older\)/);
  }
  const noResponse = fake(() => ({ error: new AxiosError("timeout of 1000ms exceeded", "ECONNABORTED") }));
  const r2 = await checkResourceCustomFieldKeys(
    { resourceType: "workitems", attributes: { myField: 1 }, scopeLabel: "a new 'task' Work Item in P36", projectId: "P36", type: "task" },
    ctx,
    noResponse.opts,
  );
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.match(r2.reason, /^Cannot validate custom field keys for a new 'task' Work Item in P36: .*timeout of 1000ms exceeded.*Retry once Polarion is reachable\.$/);
    assert.doesNotMatch(r2.reason, /Cannot read/);
  }
});

test("keys: read-only and not-writable fields produce exactly their warnings", async () => {
  const f = metaFor({
    title: {},
    ro: { readOnly: true },
    ro2: { readonly: true },
    wr: { writable: false },
    rw: { readOnly: false, writable: true },
    plain: {},
  });
  const warnings: string[] = [];
  const result = await checkResourceCustomFieldKeys(
    { resourceType: "workitems", attributes: { ro: 1, ro2: 1, wr: 1, rw: 1, plain: 1 }, scopeLabel: "Work Item P36b/W", instancePath: "/projects/P36b/workitems/W" },
    ctx,
    f.opts,
    undefined,
    warnings,
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(warnings, [
    "Field 'ro' is read-only or not writable for Work Item P36b/W.",
    "Field 'ro2' is read-only or not writable for Work Item P36b/W.",
    "Field 'wr' is read-only or not writable for Work Item P36b/W.",
  ]);
});

test("keys: warnings are optional, and a candidate with no metadata entry is refused as unknown", async () => {
  const withRo = metaFor({ title: {}, myField: { readOnly: true } });
  assert.deepEqual(
    await checkResourceCustomFieldKeys({ resourceType: "workitems", attributes: { myField: 1 }, scopeLabel: "Work Item P37", instancePath: "/projects/P37/workitems/W37" }, ctx, withRo.opts),
    { ok: true },
  );
  const noEntry = metaFor({ title: {} });
  const warnings: string[] = [];
  assert.deepEqual(
    await checkResourceCustomFieldKeys({ resourceType: "workitems", attributes: { ghost: 1 }, scopeLabel: "Work Item P37/W37b", instancePath: "/projects/P37/workitems/W37b" }, ctx, noEntry.opts, undefined, warnings),
    { ok: false, reason: "Unknown field key(s) ghost for Work Item P37/W37b, not defined for this type. Other field ids this type has: (none)." },
  );
  assert.deepEqual(warnings, []);
});

test("keys: an update uses the instance path with a plain GET and no params", async () => {
  const f = metaFor({ myField: {} });
  await checkResourceCustomFieldKeys({ resourceType: "workitems", attributes: { myField: 1 }, scopeLabel: "Work Item P38/W38", instancePath: "/projects/P38/workitems/W38" }, ctx, f.opts);
  assert.equal(f.urls()[0], `${base}/projects/P38/workitems/W38/actions/getFieldsMetadata`);
  assert.equal(f.calls[0].method, "GET");
  assert.equal(f.calls[0].params, undefined);
});

test("keys: an instance 404 falls back to the project scope with the item's type, for normal and two-character project ids", async () => {
  for (const project of ["P39", "PR40"]) {
    const f = fake((url) => {
      if (url === `${base}/projects/${project}/workitems/W39/actions/getFieldsMetadata`) return { status: 404 };
      if (url === `${base}/projects/${project}/workitems/W39`) return { data: { data: { attributes: { type: "task" } } } };
      if (url === `${base}/projects/${project}/actions/getFieldsMetadata`) return { data: { data: { attributes: { myField: {} } } } };
      return undefined;
    });
    const result = await checkResourceCustomFieldKeys(
      { resourceType: "workitems", attributes: { myField: 1 }, scopeLabel: "Work Item P39/W39", instancePath: `/projects/${project}/workitems/W39` },
      ctx,
      f.opts,
    );
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(f.calls[1].params, { "fields[workitems]": "type" });
    assert.equal(f.calls[1].method, "GET");
    assert.deepEqual(f.calls[2].params, { resourceType: "workitems", targetType: "task" });
    assert.equal(f.calls[2].method, "GET");
  }
});

test("keys: a 404 on a non-work-item resource is not retried, and a 500 on a work item is not retried", async () => {
  const testRun = fake((url) => {
    if (url === `${base}/projects/P41/testruns/T41/actions/getFieldsMetadata`) return { status: 404 };
    if (url === `${base}/projects/P41/testruns/T41`) return { data: { data: { attributes: { type: "task" } } } };
    if (url === `${base}/projects/P41/actions/getFieldsMetadata`) return { data: { data: { attributes: { myField: {} } } } };
    return undefined;
  });
  const r1 = await checkResourceCustomFieldKeys(
    { resourceType: "testruns", attributes: { myField: 1 }, scopeLabel: "Test Run 'P41/T41'", instancePath: "/projects/P41/testruns/T41" },
    ctx,
    testRun.opts,
  );
  assert.equal(r1.ok, false);
  if (!r1.ok) assert.match(r1.reason, /^Cannot validate custom field keys for Test Run 'P41\/T41': Polarion refused the request \(HTTP 404\)/);
  assert.equal(testRun.urls().some((u) => u === `${base}/projects/P41/actions/getFieldsMetadata`), false);

  const serverError = fake((url) => {
    if (url === `${base}/projects/P41b/workitems/W41/actions/getFieldsMetadata`) return { status: 500 };
    if (url === `${base}/projects/P41b/workitems/W41`) return { data: { data: { attributes: { type: "task" } } } };
    if (url === `${base}/projects/P41b/actions/getFieldsMetadata`) return { data: { data: { attributes: { myField: {} } } } };
    return undefined;
  });
  const r2 = await checkResourceCustomFieldKeys(
    { resourceType: "workitems", attributes: { myField: 1 }, scopeLabel: "Work Item P41b/W41", instancePath: "/projects/P41b/workitems/W41" },
    ctx,
    serverError.opts,
  );
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.match(r2.reason, /^Cannot validate custom field keys for Work Item P41b\/W41: Polarion refused the request \(HTTP 500\).*Retry once Polarion is reachable\./);
  assert.equal(serverError.urls().some((u) => u === `${base}/projects/P41b/actions/getFieldsMetadata`), false);
});

test("keys: an instance path with a trailing segment is not treated as a work item", async () => {
  const f = fake((url) => {
    if (url === `${base}/projects/P42/workitems/W42/extra/actions/getFieldsMetadata`) return { status: 404 };
    if (url === `${base}/projects/P42/workitems/W42/extra`) return { data: { data: { attributes: { type: "task" } } } };
    if (url === `${base}/projects/P42/actions/getFieldsMetadata`) return { data: { data: { attributes: { myField: {} } } } };
    return undefined;
  });
  const result = await checkResourceCustomFieldKeys(
    { resourceType: "workitems", attributes: { myField: 1 }, scopeLabel: "Work Item P42/W42/extra", instancePath: "/projects/P42/workitems/W42/extra" },
    ctx,
    f.opts,
  );
  assert.equal(result.ok, false);
  assert.equal(f.urls().some((u) => u === `${base}/projects/P42/actions/getFieldsMetadata`), false);
});

test("keys: a typeless create uses the '~' target type, and different types are looked up separately", async () => {
  const f = metaFor({ myField: {} });
  const create = (extra: Record<string, unknown>) =>
    checkResourceCustomFieldKeys({ resourceType: "workitems", attributes: { myField: 1 }, scopeLabel: "x", projectId: "P43", ...extra }, ctx, f.opts);
  assert.deepEqual(await create({ type: "task" }), { ok: true });
  assert.deepEqual(await create({ type: "defect" }), { ok: true });
  assert.deepEqual(await create({ type: "task" }), { ok: true });
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls.map((c) => (c.params as { targetType: string }).targetType), ["task", "defect"]);

  const typeless = metaFor({ myField: {} });
  assert.deepEqual(
    await checkResourceCustomFieldKeys({ resourceType: "collections", attributes: { myField: 1 }, scopeLabel: "c", projectId: "P43c" }, ctx, typeless.opts),
    { ok: true },
  );
  assert.deepEqual(typeless.calls[0].params, { resourceType: "collections", targetType: "~" });
});

test("keys: cached metadata is reused within the TTL and refetched once it has passed", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = metaFor({ myField: {} });
  const run = () =>
    checkResourceCustomFieldKeys({ resourceType: "workitems", attributes: { myField: 1 }, scopeLabel: "Work Item P44/W44", instancePath: "/projects/P44/workitems/W44" }, ctx, f.opts, 1000);
  assert.deepEqual(await run(), { ok: true });
  assert.equal(f.calls.length, 1);
  now += 999;
  assert.deepEqual(await run(), { ok: true });
  assert.equal(f.calls.length, 1);
  now += 1;
  assert.deepEqual(await run(), { ok: true });
  assert.equal(f.calls.length, 2);
});

// ---------------------------------------------------------------------------
// User references
// ---------------------------------------------------------------------------

test("users: only typed users with string ids are checked, single objects included", async () => {
  const f = fake(() => ({ data: {} }));
  const result = await checkWorkItemUserReferences(
    {
      assignee: { data: { type: "users", id: "uA" } },
      votes: { data: [{ type: "projects", id: "x" }, { type: "users" }, { id: "noType" }, null, { type: "users", id: 9 }] },
      watches: { data: [{ type: "users", id: "uB" }] },
    },
    ctx,
    f.opts,
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(f.urls(), [`${base}/users/uA`, `${base}/users/uB`]);
  assert.equal(f.calls[0].method, "GET");
});

test("users: a confirmed user is cached; a repeat check makes no request", async () => {
  const f = fake(() => ({ data: {} }));
  const relationships = { assignee: { data: { type: "users", id: "uC" } } };
  assert.deepEqual(await checkWorkItemUserReferences(relationships, ctx, f.opts), { ok: true });
  assert.deepEqual(await checkWorkItemUserReferences(relationships, ctx, f.opts), { ok: true });
  assert.equal(f.calls.length, 1);
});

test("users: a positive check is repeated exactly when the TTL has passed", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = fake(() => ({ data: {} }));
  const relationships = { assignee: { data: { type: "users", id: "uD" } } };
  const run = () => checkWorkItemUserReferences(relationships, ctx, f.opts, 1000);
  assert.deepEqual(await run(), { ok: true });
  assert.equal(f.calls.length, 1);
  now += 999;
  assert.deepEqual(await run(), { ok: true });
  assert.equal(f.calls.length, 1);
  now += 1;
  assert.deepEqual(await run(), { ok: true });
  assert.equal(f.calls.length, 2);
});

test("users: a missing user is refused by name, and the refusal is not cached", async () => {
  const f = fake((url) => (url.endsWith("/users/ghost") ? { status: 404 } : undefined));
  const relationships = { watches: { data: [{ type: "users", id: "ghost" }] } };
  const expected = { ok: false, reason: "User 'ghost' does not exist. Refusing the write." };
  assert.deepEqual(await checkWorkItemUserReferences(relationships, ctx, f.opts), expected);
  assert.deepEqual(await checkWorkItemUserReferences(relationships, ctx, f.opts), expected);
  assert.equal(f.calls.length, 2);
});

test("users: a server error is refused as unconfirmable, with the HTTP detail", async () => {
  const f = fake(() => ({ status: 500 }));
  const result = await checkWorkItemUserReferences({ votes: { data: { type: "users", id: "uE" } } }, ctx, f.opts);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.reason, /^Cannot confirm User 'uE' exists: Polarion refused the request \(HTTP 500\)/);
    assert.match(result.reason, /Refusing the write -- an unresolvable reference persists silently\. Retry once Polarion is reachable\.$/);
  }
});

test("users: a failure with no HTTP response or a plain error is refused, not thrown", async () => {
  const noResponse = fake(() => ({ error: new AxiosError("timeout of 1000ms exceeded", "ECONNABORTED") }));
  const r1 = await checkWorkItemUserReferences({ assignee: { data: { type: "users", id: "uF" } } }, ctx, noResponse.opts);
  assert.equal(r1.ok, false);
  if (!r1.ok) {
    assert.match(r1.reason, /^Cannot confirm User 'uF' exists: .*timeout of 1000ms exceeded\. Refusing/);
    assert.doesNotMatch(r1.reason, /Cannot read/);
  }
  const plain = fake(() => ({ error: new Error("dns failure") }));
  assert.deepEqual(await checkWorkItemUserReferences({ assignee: { data: { type: "users", id: "uG" } } }, ctx, plain.opts), {
    ok: false,
    reason: "Cannot confirm User 'uG' exists: dns failure. Refusing the write -- an unresolvable reference persists silently. Retry once Polarion is reachable.",
  });
});

// ---------------------------------------------------------------------------
// Cache capacity (shared _userExistsCache: snapshotted and restored)
// ---------------------------------------------------------------------------

test("cache cap: the oldest entry is evicted only when full, and expired entries are purged at the cap (inclusive)", async (t) => {
  const saved = [..._userExistsCache];
  _userExistsCache.clear();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const has = (id: string) => [..._userExistsCache.keys()].some((k) => k.endsWith(`::${id}`));
  const users = (from: number, to: number) => ({
    assignee: { data: Array.from({ length: to - from }, (_, i) => ({ type: "users", id: `u${from + i}` })) },
  });
  try {
    const f = fake(() => ({ data: {} }));
    // Fill to exactly the cap: entries expire at now + 1000.
    await checkWorkItemUserReferences(users(0, MAX_CACHE_ENTRIES), ctx, f.opts, 1000);
    assert.equal(_userExistsCache.size, MAX_CACHE_ENTRIES);

    // Full, nothing expired: the oldest entry makes room for the new one.
    now += 500;
    await checkWorkItemUserReferences(users(MAX_CACHE_ENTRIES, MAX_CACHE_ENTRIES + 1), ctx, f.opts, 1000);
    assert.equal(_userExistsCache.size, MAX_CACHE_ENTRIES);
    assert.equal(has("u0"), false);
    assert.equal(has("u1"), true);
    assert.equal(has(`u${MAX_CACHE_ENTRIES}`), true);

    // At exactly the expiry instant the 4,999 old entries are expired and purged; the fresher one survives.
    now += 500;
    await checkWorkItemUserReferences(users(MAX_CACHE_ENTRIES + 1, MAX_CACHE_ENTRIES + 2), ctx, f.opts, 1000);
    assert.equal(_userExistsCache.size, 2);
    assert.equal(has(`u${MAX_CACHE_ENTRIES}`), true);
  } finally {
    _userExistsCache.clear();
    for (const [k, v] of saved) _userExistsCache.set(k, v);
  }
});
