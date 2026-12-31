import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { collect, feedName, releaseConfig, manifest } from "../scripts/release.mjs";

const key = Buffer.from("untrusted comment: test\n" + Buffer.alloc(42).toString("base64")).toString(
  "base64",
);
const env = {
  MOVIBOX_UPDATE_ENDPOINT: "https://updates.example/latest.json",
  MOVIBOX_UPDATE_PUBLIC_KEY: key,
  TAURI_SIGNING_PRIVATE_KEY: "test-only",
};
test("release preflight refuses incomplete or insecure distribution configuration", () => {
  assert.equal(releaseConfig("local", "darwin", {}).bundle.createUpdaterArtifacts, false);
  assert.throws(() => releaseConfig("signed", "linux", {}), /Missing/);
  assert.throws(
    () =>
      releaseConfig("signed", "linux", {
        ...env,
        MOVIBOX_UPDATE_ENDPOINT: "http://updates.example",
      }),
    /HTTPS/,
  );
  assert.throws(
    () => releaseConfig("signed", "linux", { ...env, MOVIBOX_UPDATE_PUBLIC_KEY: "invalid" }),
    /public|pub/i,
  );
  // Without a Developer ID the Mac app is signed ad hoc, and its updates are still signed.
  const adHoc = releaseConfig("signed", "darwin", env);
  assert.equal(adHoc.bundle.macOS.signingIdentity, "-");
  assert.equal(adHoc.bundle.createUpdaterArtifacts, true);
  assert.throws(
    () => releaseConfig("signed", "darwin", { ...env, APPLE_SIGNING_IDENTITY: "-" }),
    /Developer ID/,
  );
  assert.throws(
    () =>
      releaseConfig("signed", "darwin", {
        ...env,
        APPLE_SIGNING_IDENTITY: "Developer ID Application: Test",
      }),
    /notarization/,
  );
  assert.equal(releaseConfig("signed", "linux", env).bundle.createUpdaterArtifacts, true);
});
test("feed generation requires a detached signature, correct artifact and unique platforms", () => {
  const read = (path) =>
    path.endsWith(".sig")
      ? Buffer.from("untrusted comment: fixture\ntest").toString("base64")
      : Buffer.from("owned artifact");
  assert.throws(() => manifest("0.9.22", "http://updates.example", [], read), /HTTPS/);
  assert.throws(
    () => manifest("0.9.22", "https://updates.example", [["darwin-aarch64", "MoviBox.dmg"]], read),
    /artifact/,
  );
  assert.throws(
    () =>
      manifest(
        "0.9.22",
        "https://updates.example",
        [["darwin-aarch64", "MoviBox.app.tar.gz"]],
        () => "",
      ),
    /signature/,
  );
  assert.throws(
    () =>
      manifest(
        "0.9.22",
        "https://updates.example",
        [
          ["linux-x86_64", "a.AppImage"],
          ["linux-x86_64", "b.AppImage"],
        ],
        read,
      ),
    /duplicate/,
  );
  const result = manifest(
    "0.9.22",
    "https://updates.example/v0.9.22/",
    [["darwin-aarch64", "MoviBox arm.app.tar.gz"]],
    read,
  );
  assert.equal(
    result.feed.platforms["darwin-aarch64"].url,
    "https://updates.example/v0.9.22/MoviBox%20arm.app.tar.gz",
  );
  assert.match(result.checksums, /^[a-f0-9]{64}  MoviBox arm.app.tar.gz\n$/);
});
test("a phone update has its own feed and is never mixed into the desktop one", () => {
  const read = (path) =>
    path.endsWith(".sig")
      ? Buffer.from("untrusted comment: fixture\ntest").toString("base64")
      : Buffer.from("owned artifact");
  assert.equal(feedName("android-aarch64"), "android.json");
  assert.equal(feedName("windows-x86_64"), "latest.json");
  const phone = manifest(
    "1.0.1",
    "https://updates.example/v1.0.1/",
    [["android-aarch64", "MoviBox_1.0.1_android-aarch64.apk"]],
    read,
    "  Faster search.  ",
  );
  assert.equal(
    phone.feed.platforms["android-aarch64"].url,
    "https://updates.example/v1.0.1/MoviBox_1.0.1_android-aarch64.apk",
  );
  assert.equal(phone.feed.notes, "Faster search.");
  assert.throws(
    () => manifest("1.0.1", "https://updates.example", [["android-aarch64", "a.exe"]], read),
    /artifact/,
  );
  assert.throws(
    () =>
      manifest(
        "1.0.1",
        "https://updates.example",
        [
          ["linux-x86_64", "a.AppImage"],
          ["android-aarch64", "a.apk"],
        ],
        read,
      ),
    /separate feeds/,
  );
});
test("build outputs are renamed by version and platform, with one updater artifact each", () => {
  const { copies, entries } = collect("1.0.1", [
    [
      "movibox-darwin-aarch64-signed",
      ["macos/MoviBox.app.tar.gz", "macos/MoviBox.app.tar.gz.sig", "dmg/MoviBox_1.0.1_aarch64.dmg"],
    ],
    [
      "movibox-darwin-x86_64-signed",
      ["macos/MoviBox.app.tar.gz", "macos/MoviBox.app.tar.gz.sig", "dmg/MoviBox_1.0.1_x64.dmg"],
    ],
    [
      "movibox-windows-x86_64-signed",
      ["nsis/MoviBox_1.0.1_x64-setup.exe", "nsis/MoviBox_1.0.1_x64-setup.exe.sig"],
    ],
    [
      "movibox-linux-x86_64-signed",
      [
        "appimage/MoviBox_1.0.1_amd64.AppImage",
        "appimage/MoviBox_1.0.1_amd64.AppImage.sig",
        "deb/MoviBox_1.0.1_amd64.deb",
      ],
    ],
  ]);
  assert.deepEqual(entries, [
    ["darwin-aarch64", "MoviBox_1.0.1_darwin-aarch64.app.tar.gz"],
    ["darwin-x86_64", "MoviBox_1.0.1_darwin-x86_64.app.tar.gz"],
    ["windows-x86_64", "MoviBox_1.0.1_windows-x86_64-setup.exe"],
    ["linux-x86_64", "MoviBox_1.0.1_linux-x86_64.AppImage"],
  ]);
  const names = copies.map((copy) => copy.name);
  assert.equal(new Set(names).size, names.length);
  for (const name of [
    "MoviBox_1.0.1_darwin-aarch64.dmg",
    "MoviBox_1.0.1_darwin-aarch64.app.tar.gz.sig",
    "MoviBox_1.0.1_windows-x86_64-setup.exe.sig",
    "MoviBox_1.0.1_linux-x86_64.deb",
  ])
    assert.ok(names.includes(name), name);
  assert.equal(
    copies.find((copy) => copy.name === "MoviBox_1.0.1_darwin-x86_64.dmg").from,
    join("movibox-darwin-x86_64-signed", "dmg", "MoviBox_1.0.1_x64.dmg"),
  );
  assert.throws(
    () => collect("1.0.1", [["movibox-linux-x86_64-signed", ["deb/MoviBox_1.0.1_amd64.deb"]]]),
    /exactly one signed updater artifact/,
  );
  assert.throws(
    () => collect("1.0.1", [["movibox-windows-x86_64-signed", ["nsis/a-setup.exe"]]]),
    /exactly one signed updater artifact/,
  );
  assert.throws(() => collect("1.0.1", [["something-else", []]]), /Unexpected build folder/);
  assert.throws(() => collect("1.0.1", []), /No signed build/);
});
