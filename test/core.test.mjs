import { test } from "node:test";
import assert from "node:assert/strict";
import { createCommentStore, createHandler, memoryPersistence, handlesIn, normalizeHandle } from "../src/core.ts";

const boot = async () => {
  const store = await createCommentStore({ persistence: memoryPersistence(), adminToken: "admin" });
  return createHandler(() => store, { base: "/api/commentlayer", cors: true });
};
const call = (handle, method, path, { body, token, admin } = {}) =>
  handle(new Request(`https://x.test/api/commentlayer${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { "X-Comment-Token": token } : {}), ...(admin ? { "X-Comment-Admin": admin } : {}) }, body: body ? JSON.stringify(body) : undefined }));

test("starts with one round and no comments", async () => {
  const handle = await boot();
  const v = await (await call(handle, "GET", "/versions")).json();
  assert.equal(v.current, "r1");
  assert.deepEqual(await (await call(handle, "GET", "/comments")).json(), []);
});

test("creates, lists, edits and deletes with owner tokens", async () => {
  const handle = await boot();
  const payload = { page: "/", selector: "h1", x: 0.5, y: 0.2, author: "Ann", text: "Tighter headline" };
  const created = await (await call(handle, "POST", "/comments", { body: payload, token: "ann" })).json();
  assert.equal(created.mine, true);
  const asBob = await (await call(handle, "GET", "/comments?page=/", { token: "bob" })).json();
  assert.equal(asBob[0].mine, false);
  const denied = await call(handle, "PATCH", `/comments/${created.id}`, { body: { text: "nope" }, token: "bob" });
  assert.equal(denied.status, 403);
  const resolved = await (await call(handle, "PATCH", `/comments/${created.id}`, { body: { resolved: true }, token: "bob" })).json();
  assert.equal(resolved.resolved, true);
  const byAdmin = await (await call(handle, "PATCH", `/comments/${created.id}`, { body: { text: "Edited by admin" }, token: "bob", admin: "admin" })).json();
  assert.equal(byAdmin.text, "Edited by admin");
  assert.equal((await call(handle, "DELETE", `/comments/${created.id}`, { token: "ann" })).status, 204);
  assert.deepEqual(await (await call(handle, "GET", "/comments")).json(), []);
});

test("rounds need the admin token and the csv export works", async () => {
  const handle = await boot();
  assert.equal((await call(handle, "POST", "/versions", { body: { label: "Round 2" } })).status, 403);
  const r2 = await (await call(handle, "POST", "/versions", { body: { label: "Round 2" }, admin: "admin" })).json();
  assert.equal(r2.id, "r2");
  await call(handle, "POST", "/comments", { body: { page: "/about", selector: "p", x: 0.1, y: 0.1, author: "Ann", text: 'Says "hi"' }, token: "ann" });
  const csv = await (await call(handle, "GET", "/comments.csv")).text();
  assert.match(csv, /"Round 2","\/about","Ann"/);
  assert.match(csv, /"Says ""hi"""/);
});

test("validates input and answers preflight", async () => {
  const handle = await boot();
  assert.equal((await call(handle, "POST", "/comments", { body: { page: "/" }, token: "ann" })).status, 400);
  assert.equal((await call(handle, "GET", "/nope")).status, 404);
  const pre = await call(handle, "OPTIONS", "/comments");
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
});

test("votes are one per person, exclusive, and come back as counts only", async () => {
  const handle = await boot();
  const c = await (await call(handle, "POST", "/comments", { body: { page: "/", selector: "h1", x: 0.5, y: 0.2, author: "Ann", text: "Nice" }, token: "ann" })).json();
  let r = await (await call(handle, "POST", `/comments/${c.id}/vote`, { body: { vote: "up" }, token: "bob" })).json();
  assert.deepEqual(r.votes, { up: 1, down: 0 });
  assert.equal(r.myVote, "up");
  r = await (await call(handle, "POST", `/comments/${c.id}/vote`, { body: { vote: "up" }, token: "ann" })).json();
  assert.deepEqual(r.votes, { up: 2, down: 0 });
  r = await (await call(handle, "POST", `/comments/${c.id}/vote`, { body: { vote: "down" }, token: "bob" })).json();
  assert.deepEqual(r.votes, { up: 1, down: 1 });
  assert.equal(r.myVote, "down");
  r = await (await call(handle, "POST", `/comments/${c.id}/vote`, { body: { vote: "down" }, token: "bob" })).json();
  assert.deepEqual(r.votes, { up: 1, down: 0 });
  assert.equal(r.myVote, null);
  assert.equal((await call(handle, "POST", `/comments/${c.id}/vote`, { body: { vote: "sideways" }, token: "bob" })).status, 400);
  const asCarol = await (await call(handle, "GET", "/comments", { token: "carol" })).json();
  assert.deepEqual(asCarol[0].votes, { up: 1, down: 0 });
  assert.equal(asCarol[0].myVote, null);
  assert.equal("reactions" in asCarol[0], false);
});

test("keeps what was clicked: tag, snippet and viewport, in the api and the csv", async () => {
  const handle = await boot();
  const body = { page: "/", selector: "main>h1:nth-of-type(1)", x: 0.25, y: 0.5, px: 300, py: 120, tag: "h1", snippet: "Modern, AI-first engineering", vw: 1440, vh: 900, author: "Ann", text: "Shorter" };
  const created = await (await call(handle, "POST", "/comments", { body, token: "ann" })).json();
  assert.equal(created.tag, "h1");
  assert.equal(created.snippet, "Modern, AI-first engineering");
  assert.equal(created.vw, 1440);
  const bare = await (await call(handle, "POST", "/comments", { body: { page: "/", selector: "p", x: 0, y: 0, author: "Bob", text: "Old client" }, token: "bob" })).json();
  assert.equal(bare.tag, null);
  const csv = await (await call(handle, "GET", "/comments.csv")).text();
  assert.match(csv, /"text","element","snippet","selector","x","y","viewport"/);
  assert.match(csv, /"Shorter","h1","Modern, AI-first engineering","main>h1:nth-of-type\(1\)","0.25","0.5","1440x900"/);
});

// ── assignment ───────────────────────────────────────────────────────────────
test("finds mentions in a note, and leaves email addresses and URLs alone", () => {
  assert.deepEqual(handlesIn("@jake can you fix this?"), ["jake"]);
  assert.deepEqual(handlesIn("cc @Jake, @design-team and (@dev_2). Thanks @JAKE!"), ["jake", "design-team", "dev_2"]);
  assert.deepEqual(handlesIn("line one\n@jane line two"), ["jane"]);
  assert.deepEqual(handlesIn("@jake's call"), ["jake"]);
  assert.deepEqual(handlesIn("mail jake@example.com or see https://x.test/@jake and x.test/a@b"), []);
  assert.deepEqual(handlesIn("price is 5 @ 10, and a lone @ here, and @-nope"), []);
  assert.deepEqual(handlesIn("@" + "a".repeat(31)), []);
  assert.deepEqual(handlesIn("@" + "a".repeat(30)), ["a".repeat(30)]);
  assert.deepEqual(handlesIn("@jake.smith"), ["jake"]);
  assert.deepEqual(handlesIn("@élodie @名前"), []);
});

test("normalizes handles and rejects what isn't one", () => {
  assert.equal(normalizeHandle(" @Jake "), "jake");
  assert.equal(normalizeHandle("design_team-2"), "design_team-2");
  for (const bad of ["", "@", "-jake", "jake smith", "jake.smith", "a".repeat(31), "<b>", null, 42, ["jake"]]) assert.equal(normalizeHandle(bad), "", String(bad));
});

test("a mention assigns the note; assignees can be set, filtered and exported", async () => {
  const handle = await boot();
  const payload = { page: "/", selector: "h1", x: 0.5, y: 0.2, author: "Ann" };
  const plain = await (await call(handle, "POST", "/comments", { body: { ...payload, text: "No one named" }, token: "ann" })).json();
  assert.deepEqual(plain.assignees, []);
  const a = await (await call(handle, "POST", "/comments", { body: { ...payload, text: "@Jake and @design: tighten this" }, token: "ann" })).json();
  assert.deepEqual(a.assignees, ["jake", "design"]);
  const b = await (await call(handle, "POST", "/comments", { body: { ...payload, text: "also @jake", assignees: ["Bill", "@jake", "not valid!", 7] }, token: "ann" })).json();
  assert.deepEqual(b.assignees, ["bill", "jake"]);

  const forJake = await (await call(handle, "GET", "/comments?assignee=@Jake")).json();
  assert.deepEqual(forJake.map((c) => c.id), [a.id, b.id]);
  assert.equal((await (await call(handle, "GET", "/comments?assignee=design")).json()).length, 1);
  assert.equal((await (await call(handle, "GET", "/comments?assignee=nobody")).json()).length, 0);
  assert.equal((await (await call(handle, "GET", "/comments")).json()).length, 3);

  const csv = await (await call(handle, "GET", "/comments.csv")).text();
  assert.match(csv.split("\r\n")[0], /"viewport","assignees","replies"$/);
  assert.match(csv.split("\r\n")[2], /"jake, design",""$/);
});

test("anyone on the layer can reassign; editing adds new mentions but never unassigns", async () => {
  const handle = await boot();
  const made = await (await call(handle, "POST", "/comments", { body: { page: "/", selector: "h1", x: 0.5, y: 0.2, author: "Ann", text: "@jake fix" }, token: "ann" })).json();
  const byBob = await (await call(handle, "PATCH", `/comments/${made.id}`, { body: { assignees: ["jane"] }, token: "bob" })).json();
  assert.deepEqual(byBob.assignees, ["jane"]);
  assert.equal(byBob.text, "@jake fix");
  assert.equal(byBob.updatedAt, null, "reassigning is not an edit");

  const edited = await (await call(handle, "PATCH", `/comments/${made.id}`, { body: { text: "fix, cc @bill" }, token: "ann" })).json();
  assert.deepEqual(edited.assignees, ["jane", "bill"]);
  const both = await (await call(handle, "PATCH", `/comments/${made.id}`, { body: { text: "now for @dev", assignees: [] }, token: "ann" })).json();
  assert.deepEqual(both.assignees, ["dev"]);
  const cleared = await (await call(handle, "PATCH", `/comments/${made.id}`, { body: { assignees: [] }, token: "bob" })).json();
  assert.deepEqual(cleared.assignees, []);

  assert.equal((await call(handle, "PATCH", `/comments/${made.id}`, { body: { assignees: "jake" }, token: "bob" })).status, 400);
  assert.equal((await call(handle, "PATCH", `/comments/${made.id}`, { body: { text: "not mine @x" }, token: "bob" })).status, 403);
  assert.deepEqual((await (await call(handle, "GET", "/comments")).json())[0].assignees, [], "a refused edit assigns nobody");
  const many = await (await call(handle, "PATCH", `/comments/${made.id}`, { body: { assignees: Array.from({ length: 25 }, (_, i) => `p${i}`) }, token: "bob" })).json();
  assert.equal(many.assignees.length, 10);
});

test("notes saved before assignment existed read as unassigned", async () => {
  const old = { id: "old1", page: "/", selector: "h1", x: 0.1, y: 0.1, px: null, py: null, author: "Ann", text: "@jake from before", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: null, resolved: false, version: "r1", owner: "h" };
  const store = await createCommentStore({ persistence: memoryPersistence({ comments: [old], versions: [{ id: "r1", label: "Round 1", createdAt: "2026-01-01T00:00:00.000Z" }] }) });
  assert.deepEqual(store.list({ tokenHash: null, admin: null })[0].assignees, []);
  assert.equal(store.list({ assignee: "jake", tokenHash: null, admin: null }).length, 0);
});

test("the csv never hands a spreadsheet a formula", async () => {
  const persistence = memoryPersistence();
  const handle = createHandler(() => createCommentStore({ persistence }), { base: "" });
  const post = (text, author = "Ann") => handle(new Request("https://x.test/comments", { method: "POST", headers: { "Content-Type": "application/json", "X-Comment-Token": "t" }, body: JSON.stringify({ page: "/", selector: "h1", x: 0.5, y: 0.5, author, text }) }));
  await post("@jake fix this");
  await post('=HYPERLINK("https://evil.test","click")', "+Mallory");
  await post("-1 point", "Bob");
  await post("plain note");
  const csv = await (await handle(new Request("https://x.test/comments.csv"))).text();
  assert.ok(csv.includes(`"'@jake fix this"`));
  assert.ok(csv.includes(`"'=HYPERLINK(""https://evil.test"",""click"")"`));
  assert.ok(csv.includes(`"'+Mallory"`) && csv.includes(`"'-1 point"`));
  assert.ok(csv.includes(`"plain note"`) && csv.includes(`"0.5"`), "ordinary text and numbers are untouched");
  for (const cell of csv.split(/\r\n/).flatMap((row) => row.match(/"(?:[^"]|"")*"/g) ?? [])) assert.ok(!/^"[=+\-@]/.test(cell), cell);
});

test("replies: anyone can answer, only the author edits or deletes, and a mention assigns the note", async () => {
  const handle = await boot();
  const note = await (await call(handle, "POST", "/comments", { body: { page: "/", selector: "h1", x: 0.1, y: 0.1, author: "Ann", text: "Make this shorter @bob" }, token: "ann" })).json();
  assert.deepEqual(note.replies, []);

  const sent = await call(handle, "POST", `/comments/${note.id}/replies`, { body: { author: "Bob", text: "Done. @cara can you check?" }, token: "bob" });
  assert.equal(sent.status, 201);
  const after = await sent.json();
  assert.equal(after.replies.length, 1);
  assert.equal(after.replies[0].mine, true);
  assert.equal(after.replies[0].owner, undefined, "owner tokens never leave the store");
  assert.deepEqual(after.assignees, ["bob", "cara"]);

  const asAnn = await (await call(handle, "GET", "/comments", { token: "ann" })).json();
  assert.equal(asAnn[0].replies[0].mine, false);
  assert.equal(asAnn[0].replies[0].author, "Bob");

  const replyId = after.replies[0].id;
  assert.equal((await call(handle, "PATCH", `/comments/${note.id}/replies/${replyId}`, { body: { text: "nope" }, token: "ann" })).status, 403);
  assert.equal((await call(handle, "DELETE", `/comments/${note.id}/replies/${replyId}`, { token: "ann" })).status, 403);
  const edited = await (await call(handle, "PATCH", `/comments/${note.id}/replies/${replyId}`, { body: { text: "Done." }, token: "bob" })).json();
  assert.equal(edited.replies[0].text, "Done.");
  assert.ok(edited.replies[0].updatedAt);
  const byAdmin = await (await call(handle, "PATCH", `/comments/${note.id}/replies/${replyId}`, { body: { text: "Fixed by admin" }, token: "ann", admin: "admin" })).json();
  assert.equal(byAdmin.replies[0].text, "Fixed by admin");

  const csv = await (await call(handle, "GET", "/comments.csv")).text();
  assert.match(csv, /"Bob: Fixed by admin"/);

  const gone = await (await call(handle, "DELETE", `/comments/${note.id}/replies/${replyId}`, { token: "bob" })).json();
  assert.deepEqual(gone.replies, []);
  assert.equal((await call(handle, "DELETE", `/comments/${note.id}/replies/${replyId}`, { token: "bob" })).status, 404);
});

test("replies: need text, an author and a token; a thread has a limit; a deleted note takes its replies", async () => {
  const handle = await boot();
  const note = await (await call(handle, "POST", "/comments", { body: { page: "/", selector: "h1", x: 0.1, y: 0.1, author: "Ann", text: "Hi" }, token: "ann" })).json();
  const url = `/comments/${note.id}/replies`;
  assert.equal((await call(handle, "POST", url, { body: { author: "Bob", text: "  " }, token: "bob" })).status, 400);
  assert.equal((await call(handle, "POST", url, { body: { text: "no author" }, token: "bob" })).status, 400);
  assert.equal((await call(handle, "POST", url, { body: { author: "Bob", text: "no token" } })).status, 400);
  assert.equal((await call(handle, "POST", url, { body: { author: "Bob", text: "x".repeat(2001) }, token: "bob" })).status, 400);
  assert.equal((await call(handle, "POST", "/comments/missing/replies", { body: { author: "Bob", text: "hi" }, token: "bob" })).status, 404);
  for (let i = 0; i < 40; i++) assert.equal((await call(handle, "POST", url, { body: { author: "Bob", text: `reply ${i}` }, token: "bob" })).status, 201);
  assert.equal((await call(handle, "POST", url, { body: { author: "Bob", text: "one too many" }, token: "bob" })).status, 409);
  assert.equal((await call(handle, "DELETE", `/comments/${note.id}`, { token: "ann" })).status, 204);
  assert.deepEqual(await (await call(handle, "GET", "/comments")).json(), []);
});
