// Intent: the approved search upgrade. Search combines words and meaning, puts notes holding
// every exact number first, lifts newer notes mildly, filters by project, kind and dates,
// shows a match score and returns the count asked for; private notes are left out unless
// asked for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { brain } from "./brain.ts";

test("notes holding every number asked come first, ahead of newer and closer ones", async () => {
  const b = await brain();
  const wanted = await b.save(
    "shop 2026-03-02 result: PR #4071 moved the totals to the server after a long argument about rounding, tax, " +
      "currency display, receipts, refunds and what the till prints when the network drops"
  );
  await b.age(wanted, 300);
  for (const n of ["one", "two", "three", "four"]) await b.save(`kettle order PR list ${n}`);
  await b.save("kettle order PR #40710");

  assert.equal((await b.found("search_brain", { query: "kettle order PR #4071" }))[0], wanted);
  assert.match(await b.call("search_brain", { query: "PR #4071", limit: 1 }), /Holds every number asked/);
  // Holding one of two numbers is not enough to jump the queue.
  assert.doesNotMatch(await b.call("search_brain", { query: "PR #4071 issue 99" }), /Holds every number asked/);
});

test("the digits of a date are not a number that was asked for", async () => {
  const b = await brain();
  const wanted = await b.save("shop result: PR #12 changed the receipt footer");
  await b.save("shop 2026-12-01 progress: PR checklist for the receipt");
  await b.save("shop 2026-12-01T09:12:00Z progress: receipt printer");

  const answer = await b.call("search_brain", { query: "PR #12" });
  assert.equal([...answer.matchAll(/Holds every number asked/g)].length, 1);
  assert.equal((await b.found("search_brain", { query: "PR #12" }))[0], wanted);
  // A date typed in the question does not become numbers every result must hold.
  assert.match(await b.call("search_brain", { query: "2026-03-05 receipt PR #12", limit: 1 }), /Holds every number asked/);
});

test("a newer note is lifted above a slightly better old one, but not above a far better one", async () => {
  const b = await brain();
  const better = await b.save("allotment rota: water the beans on Monday");
  const newer = await b.save("allotment rota: water the beans on Monday evenings please");
  await b.age(better, 200);
  assert.deepEqual(await b.found("search_brain", { query: "allotment rota water beans Monday" }), [newer, better]);

  const c = await brain();
  const best = await c.save("kite festival stall rota");
  await c.age(best, 200);
  for (let n = 1; n <= 35; n++) await c.age(await c.save(`kite festival stall plan ${"q".repeat(n)}`), 200);
  await c.save("a kite shop opens beside the old mill some time next spring");
  assert.equal((await c.found("search_brain", { query: "kite festival stall rota" }))[0], best);
});

test("project, kind and date filters narrow search and the recent list", async () => {
  const b = await brain();
  const labelled = await b.save("deploy steps: run the staging script", { project: "North Pier", kind: "lesson" });
  const unlabelled = await b.save("north_pier deploy needs the staging key rotated first");
  const other = await b.save("deploy steps: run the release script", { project: "shop", kind: "decision" });
  await b.age(unlabelled, 40);

  for (const tool of ["search_brain", "list_recent"] as const) {
    const ids = async (args: Record<string, unknown>) => (await b.found(tool, { query: "deploy", ...args })).sort();
    assert.deepEqual(await ids({ project: "north-pier" }), [labelled, unlabelled].sort(), tool);
    assert.deepEqual(await ids({ kind: "decision" }), [other], tool);
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    assert.deepEqual(await ids({ since: tenDaysAgo }), [labelled, other].sort(), tool);
    assert.deepEqual(await ids({ until: tenDaysAgo }), [unlabelled], tool);
  }
});

test("a private note appears only when private notes are asked for", async () => {
  const b = await brain();
  const hidden = await b.save("club: the school chess final is on a Friday in May", { private: true });
  const work = await b.save("work: the school portal login changes in May");

  for (const tool of ["search_brain", "list_recent"] as const) {
    assert.deepEqual(await b.found(tool, { query: "school May" }), [work], tool);
    assert.deepEqual((await b.found(tool, { query: "school May", include_private: true })).sort(), [hidden, work].sort());
  }
  assert.doesNotMatch(await b.call("read_thought", { id: hidden }), /school chess/);
  assert.match(await b.call("read_thought", { id: hidden, include_private: true }), /school chess/);
});

test("a saved note can be marked private and back without changing its text", async () => {
  const b = await brain();
  const hidden = await b.save("garden: the blue hose is kept in the shed");
  const shown = await b.save("workshop: the shed door sticks when wet");
  const retired = await b.save("garden: the green hose was kept in the shed");
  await b.call("invalidate_thought", { id: retired });
  const stored = async () =>
    (await b.db.query("SELECT id, content, created_at, embedding::text AS embedding FROM thoughts ORDER BY id")).rows;
  const before = await stored();
  const unknown = "00000000-0000-4000-8000-000000000000";

  assert.equal(
    await b.call("set_private", { ids: [hidden.toUpperCase(), retired, unknown], private: true }),
    `Now private: ${hidden}, ${retired}\nNo note with id: ${unknown}`
  );
  assert.equal(await b.call("set_private", { ids: [hidden], private: true }), `Already private: ${hidden}`);
  for (const tool of ["search_brain", "list_recent"] as const) {
    assert.deepEqual(await b.found(tool, { query: "shed" }), [shown], tool);
    assert.deepEqual((await b.found(tool, { query: "shed", include_private: true })).sort(), [hidden, shown].sort());
  }
  // A retired note keeps the mark when it comes back.
  await b.call("restore_thought", { id: retired });
  assert.deepEqual(await b.found("search_brain", { query: "shed" }), [shown]);

  assert.equal(await b.call("set_private", { ids: [hidden], private: false }), `Now not private: ${hidden}`);
  assert.deepEqual((await b.found("search_brain", { query: "shed" })).sort(), [hidden, shown].sort());
  assert.deepEqual(await stored(), before);
});

test("fifty results are returned when fifty are asked for, each with a match score and long ones cut", async () => {
  const b = await brain();
  for (let n = 0; n < 60; n++) await b.save(`garden log entry ${"x".repeat(n + 1)} watered the tomatoes`);
  const long = await b.save(`garden tomatoes: ${"prune the lower leaves. ".repeat(40)}END`);

  const answer = await b.call("search_brain", { query: "garden tomatoes", limit: 50 });
  assert.equal([...answer.matchAll(/· id: /g)].length, 50);
  assert.equal([...answer.matchAll(/Match: -?\d\.\d\d/g)].length, 50);
  const recent = await b.call("list_recent", { limit: 1 });
  assert.match(recent, /cut; read_thought shows all of it/);
  assert.doesNotMatch(recent, /END/);
  assert.match(await b.call("read_thought", { id: long }), /END/);
});

test("a server set to another embedding model refuses to search or save", async (t) => {
  const b = await brain();
  await b.save("the first note fixes the model this database holds");
  process.env.EMBEDDING_PROVIDER = "ollama";
  t.after(() => (process.env.EMBEDDING_PROVIDER = "google"));

  assert.match(await b.call("search_brain", { query: "model" }), /^Error: Embedding model mismatch/);
  assert.match(await b.call("capture_thought", { content: "another" }), /^Error: Embedding model mismatch/);
  assert.equal((await b.db.query("SELECT 1 FROM thoughts")).rows.length, 1);
});

test("a stored note with an all-zero vector does not rank as the closest match", async () => {
  const b = await brain();
  const wanted = await b.save("the boiler service is booked for April");
  // The real database holds one such note.
  await b.db.query("INSERT INTO thoughts (content, embedding) VALUES ('verification ping', $1::vector)", [
    JSON.stringify(new Array(768).fill(0)),
  ]);

  const answer = await b.call("search_brain", { query: "boiler service April" });
  assert.equal((await b.found("search_brain", { query: "boiler service April" }))[0], wanted);
  assert.doesNotMatch(answer, /NaN/);
});

test("only the tools that write nothing are marked read-only", async () => {
  const { client } = await brain();
  const { tools } = await client.listTools();
  const marked = tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
  assert.deepEqual(marked.sort(), ["brain_stats", "list_recent", "read_thought", "search_brain"]);
});
