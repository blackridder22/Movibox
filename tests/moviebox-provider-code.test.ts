/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  groupCode,
  nextStep,
  phaseAfter,
  pollDelay,
  previewSignIn,
  secondsLeft,
  shortAddress,
  spellCode,
  statusText,
  timeLeft,
  type Phase,
  type PollResult,
  type SignInCode,
} from "../src/moviebox/provider-code-flow.ts";

const phases: Phase[] = ["idle", "starting", "waiting", "connected", "expired", "used", "failed"];

test("the code is grouped for reading and spelled out for screen readers", () => {
  assert.equal(groupCode("123456"), "123 456");
  assert.equal(groupCode("12345678"), "1234 5678");
  assert.equal(groupCode("123456789"), "123 456 789");
  assert.equal(groupCode("12345"), "123 45");
  assert.equal(groupCode(""), "");
  assert.equal(spellCode("123456"), "1 2 3 4 5 6");
});

test("the address is shown the way someone would type it", () => {
  assert.equal(shortAddress("https://tor.box/link"), "tor.box/link");
  assert.equal(shortAddress("https://torbox.app/"), "torbox.app");
  assert.equal(
    shortAddress("https://torbox.app/oauth/device?app=MoviBox"),
    "torbox.app/oauth/device?app=MoviBox",
  );
});

test("the countdown rounds up, never goes below zero and reads as plain time", () => {
  assert.equal(secondsLeft(600_000, 0), 600);
  assert.equal(secondsLeft(10_000, 9_001), 1);
  assert.equal(secondsLeft(10_000, 10_000), 0);
  assert.equal(secondsLeft(10_000, 99_000), 0);
  assert.equal(timeLeft(600), "10 min 00 s");
  assert.equal(timeLeft(572), "9 min 32 s");
  assert.equal(timeLeft(61), "1 min 01 s");
  assert.equal(timeLeft(59), "59 s");
  assert.equal(timeLeft(0), "0 s");
  assert.equal(timeLeft(-5), "0 s");
});

test("each answer from a check leads to one phase, and an unknown answer stops the wait", () => {
  assert.equal(phaseAfter({ state: "waiting" }), "waiting");
  assert.equal(phaseAfter({ state: "expired" }), "expired");
  assert.equal(phaseAfter({ state: "used" }), "used");
  assert.equal(phaseAfter({ state: "connected", account: { plan: 2 } }), "connected");
  assert.equal(phaseAfter(null), "failed");
  assert.equal(phaseAfter({ state: "slow_down" } as unknown as PollResult), "failed");
});

test("every phase says what is happening in plain words", () => {
  assert.equal(statusText("waiting"), "Waiting for you to approve in the browser…");
  assert.match(statusText("expired"), /expired.*Get a new code/);
  assert.match(statusText("used"), /already used.*Get a new code/);
  for (const phase of phases) {
    for (const preview of [false, true]) {
      const text = statusText(phase, preview);
      assert.ok(text.length > 10, phase);
      assert.doesNotMatch(text, /device code|oauth|token/i, phase);
    }
  }
  assert.match(statusText("waiting", true), /^Preview only/);
  assert.match(statusText("connected", true), /^Preview only/);
});

test("each phase has one next step", () => {
  assert.deepEqual(nextStep("idle"), { label: "Get a sign-in code", does: "start" });
  assert.deepEqual(nextStep("waiting"), { label: "Open TorBox", does: "open" });
  for (const phase of ["expired", "used", "failed"] as const)
    assert.deepEqual(nextStep(phase), { label: "Get a new code", does: "start" });
  for (const phase of ["starting", "connected"] as const)
    assert.equal(nextStep(phase).does, "wait");
});

test("checks follow TorBox's pace and slow down while they keep failing", () => {
  assert.equal(pollDelay(5), 5000);
  assert.equal(pollDelay(1), 3000);
  assert.equal(pollDelay(5, 1), 10_000);
  assert.equal(pollDelay(5, 2), 20_000);
  assert.equal(pollDelay(5, 9), 30_000);
  assert.equal(pollDelay(60, 3), 60_000);
});

test("the preview shows a sample code and connects on the second check", async () => {
  const request = previewSignIn(() => 1000);
  const code = (await request("provider.code.start")) as SignInCode;
  assert.equal(code.code.length, 6);
  assert.equal(code.expiresAt, 601_000);
  assert.ok(code.verificationUrl.startsWith("https://torbox.app/"));
  assert.deepEqual(await request("provider.code.poll"), { state: "waiting" });
  assert.deepEqual(await request("provider.code.poll"), { state: "connected", account: null });
  assert.equal(await request("provider.code.cancel"), null);
  // A new code starts the wait again.
  await request("provider.code.start");
  assert.deepEqual(await request("provider.code.poll"), { state: "waiting" });
});
