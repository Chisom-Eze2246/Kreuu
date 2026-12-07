import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInvocation } from "./commands.ts";

test("ordinary chat does not invoke KREUU", () => {
  assert.equal(parseInvocation("let's ship on friday"), null);
  assert.equal(parseInvocation("email me at bob@kreuu.dev"), null);
  assert.equal(parseInvocation("   "), null);
});

test("slash commands map to modes", () => {
  assert.deepEqual(parseInvocation("/summarize"), { mode: "summarize", prompt: "" });
  assert.deepEqual(parseInvocation("/brainstorm launch names"), { mode: "brainstorm", prompt: "launch names" });
  assert.deepEqual(parseInvocation("/decisions"), { mode: "decisions", prompt: "" });
  assert.deepEqual(parseInvocation("/DECIDE"), { mode: "decisions", prompt: "" });
});

test("@kreuu mentions reply, or route to richer modes", () => {
  assert.deepEqual(parseInvocation("@kreuu what did we pick for pricing?"), { mode: "reply", prompt: "what did we pick for pricing?" });
  assert.deepEqual(parseInvocation("hey @KREUU, thoughts?"), { mode: "reply", prompt: "hey thoughts?" });
  assert.deepEqual(parseInvocation("@kreuu summarise the last hour"), { mode: "summarize", prompt: "the last hour" });
  assert.deepEqual(parseInvocation("@kreuu brainstorm onboarding ideas"), { mode: "brainstorm", prompt: "onboarding ideas" });
});
