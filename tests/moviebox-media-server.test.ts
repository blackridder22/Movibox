/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addressError,
  lastRefresh,
  mediaServers,
  previewConnection,
} from "../src/moviebox/media-server.ts";

test("an address needs a web scheme, and an empty field is not an error yet", () => {
  for (const address of ["", "  ", "http://localhost:32400", " HTTPS://nas.local/jellyfin "])
    assert.equal(addressError(address), "");
  for (const address of ["localhost:32400", "192.168.1.10:8096", "ftp://nas.local", "http://"])
    assert.notEqual(addressError(address), "");
});

test("the last refresh says whether it worked", () => {
  const server = previewConnection("plex");
  assert.ok(server.connected);
  const format = (at: number) => `at ${at}`;
  assert.equal(lastRefresh({ connected: false }, format), "Not yet");
  assert.equal(lastRefresh(server, format), "Not yet");
  assert.equal(lastRefresh({ ...server, lastRefreshAt: 5 }, format), "Asked at 5");
  assert.equal(
    lastRefresh({ ...server, lastRefreshAt: 5, lastRefreshError: "Plex is starting" }, format),
    "Failed at 5",
  );
});

test("every server says where its secret is found", () => {
  assert.deepEqual(
    mediaServers.map((server) => server.id),
    ["plex", "jellyfin"],
  );
  assert.ok(mediaServers.every((server) => server.help && !addressError(server.address)));
});
