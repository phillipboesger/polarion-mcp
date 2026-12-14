import { test } from "node:test";
import assert from "node:assert/strict";
import { PROJECT, PROJECT_2, call, connectStdio, json } from "./helpers.mjs";

test("project rules constrain live requests", async (t) => {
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

test("project rules allow live writes within the allowed project", async (t) => {
  const policy = JSON.stringify([{ project: PROJECT, action: "allow" }]);
  const client = await connectStdio({ MCP_POLICY: policy });
  const created = [];
  t.after(async () => {
    const errors = [];
    for (const id of created) {
      const result = await call(client, "deleteWorkItems", { projectId: PROJECT, requestBody: { data: [{ type: "workitems", id: `${PROJECT}/${id}` }] } });
      if (result.isError) errors.push(result.thrown ?? result.text);
    }
    await client.close();
    assert.deepEqual(errors, [], "failed to remove test-owned Work Items");
  });
  const codeClient = await connectStdio({ MCP_POLICY: policy, MCP_MODE: "code" });
  t.after(() => codeClient.close());
  const checked = async (c, name, args) => {
    const result = await call(c, name, args);
    assert.equal(result.isError, false, `${name}: ${result.thrown ?? result.text}`);
    return result;
  };
  const create = async (type) => {
    const result = await checked(client, "postWorkItems", {
      projectId: PROJECT,
      requestBody: { data: [{ type: "workitems", attributes: { type, title: `Project policy live ${type}` } }] },
    });
    const id = json(result.text).data[0].id.split("/").at(-1);
    created.push(id);
    return id;
  };
  const workItemId = await create("task");
  const parentId = await create("requirement");
  const scope = { projectId: PROJECT, workItemId };
  const patch = (title) => ({ ...scope, requestBody: { data: { type: "workitems", id: `${PROJECT}/${workItemId}`, attributes: { title } } } });
  const title = async () => json((await checked(client, "getWorkItem", { ...scope, fields: { workitems: "title" } })).text).data.attributes.title;

  await checked(client, "patchWorkItem", patch("Project policy updated"));
  assert.equal(await title(), "Project policy updated");

  const comment = "Project policy live comment";
  await checked(client, "postComments", { ...scope, requestBody: { data: [{ type: "workitem_comments", attributes: { text: { type: "text/html", value: `<p>${comment}</p>` } } }] } });
  const comments = await checked(client, "getComments", { ...scope, fields: { workitem_comments: "@all" } });
  assert.ok(json(comments.text).data.some((item) => item.attributes?.text?.value?.includes(comment)), "comment was not persisted");

  const fileName = "project-policy-live.txt";
  await checked(client, "postWorkItemAttachments", { ...scope, requestBody: { resource: { data: [{ type: "workitem_attachments", attributes: { fileName } }] }, files: [Buffer.from("project policy live attachment").toString("base64")] } });
  const attachments = await checked(client, "getWorkItemAttachments", { ...scope, fields: { workitem_attachments: "fileName" } });
  assert.ok(json(attachments.text).data.some((item) => item.attributes?.fileName === fileName), "attachment was not persisted");

  await checked(client, "postLinkedWorkItems", { ...scope, requestBody: { data: [{ type: "linkedworkitems", attributes: { role: "parent" }, relationships: { workItem: { data: { type: "workitems", id: `${PROJECT}/${parentId}` } } } }] } });
  const code = `await polarion.patchWorkItem(${JSON.stringify(patch("Project policy code mode"))}); return "written";`;
  const codeResult = await checked(codeClient, "execute", { code });
  assert.equal(JSON.parse(codeResult.text).result, "written");
  assert.equal(await title(), "Project policy code mode");
});
