import { test } from "node:test";
import assert from "node:assert/strict";
import { PROJECT, PROJECT_2, call, connectStdio, json } from "./helpers.mjs";

test("project rules constrain live requests", { skip: !PROJECT_2 && "Set LIVE_PROJECT_2 to a second project" }, async (t) => {
  assert.notEqual(PROJECT, PROJECT_2);
  const policy = JSON.stringify([{ project: PROJECT, action: "allow" }]);
  const client = await connectStdio({ MCP_POLICY: policy });
  const codeClient = await connectStdio({ MCP_POLICY: policy, MCP_MODE: "code" });
  const readOnly = await connectStdio({ MCP_POLICY: JSON.stringify([{ project: PROJECT_2, action: "readOnly" }]) });
  t.after(async () => { await Promise.all([client.close(), codeClient.close(), readOnly.close()]); });
  const refused = async (c, name, args) => {
    const result = await call(c, name, args);
    assert.equal(result.isError, true, `${name}: ${result.text}`);
    assert.match(result.text, /MCP_POLICY project scope/);
  };
  const scoped = await call(client, "getWorkItems", { projectId: PROJECT, query: `project.id:${PROJECT_2}` });
  assert.equal(scoped.isError, false, scoped.text);
  assert.deepEqual(json(scoped.text).data, []);
  await refused(client, "getWorkItems", { projectId: PROJECT, query: "SQL: SELECT * FROM WORKITEM" });
  await refused(client, "getAllWorkItems", {});
  await refused(client, "getWorkItem", { projectId: PROJECT_2, workItemId: "WI-1" });
  const codeResult = await call(codeClient, "execute", { code: `return await polarion.getWorkItem(${JSON.stringify({ projectId: PROJECT_2, workItemId: "WI-1" })})` });
  assert.match(codeResult.text, /MCP_POLICY project scope/);
  await refused(client, "search_work_items", {});
  const write = { projectId: PROJECT_2, requestBody: { data: [{ type: "workitems", attributes: { type: "task", title: "Project policy test" } }] } };
  await refused(readOnly, "postWorkItems", write);
  const preview = await call(readOnly, "postWorkItems", { ...write, dry_run: true });
  assert.equal(preview.isError, false, preview.text);
  await refused(client, "postLinkedWorkItems", { projectId: PROJECT, workItemId: "WI-1", requestBody: { data: [{ type: "linkedworkitems", attributes: { role: "relates_to" }, relationships: { workItem: { data: { type: "workitems", id: `${PROJECT_2}/WI-1` } } } }] } });
  const included = await call(client, "getWorkItems", { projectId: PROJECT, include: "linkedWorkItems", "page[size]": 10 });
  assert.equal(included.isError, false, included.text);
  t.diagnostic("Known limit: included linked Work Items in GET responses are not filtered by project policy.");
});
