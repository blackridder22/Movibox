/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";

import { closeTopmost } from "../src/moviebox/back.ts";

// Node has events but no keyboard ones; the module only needs the key.
class KeyEvent extends Event {
  key: string;
  constructor(type: string, init: EventInit & { key: string }) {
    super(type, init);
    this.key = init.key;
  }
}
Object.assign(globalThis, { KeyboardEvent: KeyEvent });

function layer(name: string, closed: string[]) {
  const target = new EventTarget();
  target.addEventListener("keydown", (event) => {
    if ((event as KeyEvent).key === "Escape") closed.push(name);
  });
  return target;
}

function page(layers: EventTarget[], done: { click: () => void }[] = []) {
  return {
    querySelectorAll: (selector: string) => (selector.includes("data-back-closes") ? done : layers),
  } as unknown as Document;
}

test("Back closes only the layer that was opened last", () => {
  const closed: string[] = [];
  assert.equal(closeTopmost(page([layer("sheet", closed), layer("menu", closed)])), true);
  assert.deepEqual(closed, ["menu"]);
});

test("Back ends picking rows only when no layer is open over the list", () => {
  const closed: string[] = [];
  const done = [{ click: () => closed.push("picking") }];
  assert.equal(closeTopmost(page([layer("confirm", closed)], done)), true);
  assert.deepEqual(closed, ["confirm"]);
  assert.equal(closeTopmost(page([], done)), true);
  assert.deepEqual(closed, ["confirm", "picking"]);
});

test("Back is left to the page history when nothing is open", () => {
  assert.equal(closeTopmost(page([])), false);
});
