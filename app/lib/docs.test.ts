import { test } from "node:test";
import assert from "node:assert/strict";
import { allDocs, getDoc } from "./docs.ts";

test("every docs page has front matter and a unique order", () => {
  const docs = allDocs();
  for (const d of docs) {
    assert.ok(d.title !== `${d.slug}.md` && d.summary, `${d.slug} has no front matter`);
    assert.ok(d.order < 99, `${d.slug} has no order`);
    assert.ok(!/—/.test(d.html), `${d.slug} has an em dash`);
  }
  assert.equal(new Set(docs.map((d) => d.order)).size, docs.length);
});

test("Proof of Risk and private positions pages render", () => {
  assert.ok(getDoc("proof-of-risk")?.toc.some((t) => t.text === "Limits"));
  const p = getDoc("private-positions");
  assert.ok(p && p.title.includes("roadmap"));
  assert.deepEqual(p.toc.map((t) => t.text), ["Why it matters", "What we checked", "Why confidential balances alone are not enough", "Design", "Risks and open questions", "Milestones"]);
});
