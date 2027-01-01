// Intent: stale notes retire by fixed rules (the owner asked to "invalidate notes that are
// stale"): when a newer note names them as replaced; for progress notes only, when a final
// result is saved for the same project and number, and 30 days after saving. Lasting notes
// never retire by age, each retirement records its reason, a retired note can be restored,
// and an exact copy is refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { brain } from "./brain.ts";

test("a note named as replaced retires at once and links to its successor", async () => {
  const b = await brain();
  const old = await b.save("shop decision: ship on Fridays", { kind: "decision" });
  const next = await b.save("shop decision: ship on Tuesdays", { kind: "decision", replaces: [old] });

  assert.deepEqual(await b.found("search_brain", { query: "shop ship" }), [next]);
  assert.equal((await b.row(old)).retired_reason, "replaced");
  assert.equal((await b.row(old)).replaced_by, next);
  assert.match(await b.call("read_thought", { id: old }), new RegExp(`Retired: replaced \\| Replaced by: ${next}`));
});

test("naming an unknown note as replaced stores nothing", async () => {
  const b = await brain();
  const answer = await b.call("capture_thought", { content: "x", replaces: ["00000000-0000-4000-8000-000000000000"] });
  assert.match(answer, /^Error: No note with id/);
  assert.equal((await b.db.query("SELECT 1 FROM thoughts")).rows.length, 0);
});

test("a final result retires only the progress notes about that number in that project", async () => {
  const b = await brain();
  const done = await b.save("open_brain progress: PR #5 is in review", { project: "open_brain", kind: "progress" });
  const otherProject = await b.save("shop progress: PR #5 is in review", { project: "shop", kind: "progress" });
  const otherNumber = await b.save("open_brain progress: PR #6 is in review", { project: "open_brain", kind: "progress" });
  const blocked = await b.save("open_brain progress: issue 9 waits for PR #5", { project: "open_brain", kind: "progress" });
  const lasting = await b.save("open_brain decision: PR #5 sets the naming", { project: "open_brain", kind: "decision" });
  const nextUp = await b.save("open_brain progress: issue #9 is being built", { project: "open_brain", kind: "progress" });
  const closed = await b.save("open_brain progress: issue #3 is in review", { project: "open_brain", kind: "progress" });

  const result = await b.save("open_brain result: PR #5 merged and closes #3; next is issue #9", { project: "Open Brain", kind: "result" });

  assert.equal((await b.row(done)).retired_reason, "final-result");
  assert.equal((await b.row(done)).replaced_by, result);
  assert.equal((await b.row(closed)).retired_reason, "final-result");
  for (const kept of [otherProject, otherNumber, blocked, lasting, nextUp]) {
    assert.equal((await b.row(kept)).invalidated_at, null);
  }
});

test("a progress note retires 30 days after saving and lasting notes never retire by age", async () => {
  const b = await brain();
  const progress = await b.save("shop progress: migrating the cart", { kind: "progress" });
  const young = await b.save("shop progress: migrating the search", { kind: "progress" });
  const lasting = [];
  for (const kind of ["decision", "preference", "lesson", "result", undefined]) {
    lasting.push(await b.save(`shop ${kind} about migrating`, { kind }));
  }
  await b.age(young, 29);
  for (const id of [progress, ...lasting]) await b.age(id, 31);

  // Hidden from the moment it is past its date, before any save records it.
  assert.deepEqual((await b.found("search_brain", { query: "migrating" })).sort(), [young, ...lasting].sort());
  await b.save("an unrelated note");
  assert.equal((await b.row(progress)).retired_reason, "expired");
  for (const id of [young, ...lasting]) assert.equal((await b.row(id)).invalidated_at, null);
});

test("a restored note is back in search and does not expire again", async () => {
  const b = await brain();
  const note = await b.save("shop progress: migrating the cart", { kind: "progress" });
  await b.age(note, 31);
  await b.save("an unrelated note");

  assert.match(await b.call("restore_thought", { id: note }), /^Restored/);
  await b.save("a second unrelated note");
  assert.ok((await b.found("search_brain", { query: "migrating cart" })).includes(note));
  assert.equal((await b.row(note)).retired_reason, null);
});

test("retiring by hand records why", async () => {
  const b = await brain();
  const a = await b.save("first version");
  const c = await b.save("second version");
  const d = await b.save("a wrong note");
  await b.call("invalidate_thought", { id: a, replaced_by: c });
  await b.call("invalidate_thought", { id: d });
  assert.equal((await b.row(a)).retired_reason, "replaced");
  assert.equal((await b.row(a)).replaced_by, c);
  assert.equal((await b.row(d)).retired_reason, "manual");
});

test("an exact copy of an active note is refused with the id of the one held", async () => {
  const b = await brain();
  const first = await b.save("the recycling goes out on Monday");
  const answer = await b.call("capture_thought", { content: "  the recycling goes out on Monday\n" });
  assert.match(answer, new RegExp(`already saved \\(id: ${first}\\)`));
  assert.equal((await b.db.query("SELECT 1 FROM thoughts")).rows.length, 1);

  await b.call("invalidate_thought", { id: first });
  await b.save("the recycling goes out on Monday");
});

test("saving a note close to an older one names the older one", async () => {
  const b = await brain();
  const older = await b.save("our team standing meeting in the small upstairs room is at nine every Monday");
  const answer = await b.call("capture_thought", { content: "our team standing meeting in the small upstairs room is at ten every Monday" });
  assert.match(answer, new RegExp(`close older note exists: ${older}`));
  assert.doesNotMatch(await b.call("capture_thought", { content: "buy more coffee filters" }), /close older note/);
});
