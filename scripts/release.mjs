import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function requireValue(env, key) {
  if (!env[key]?.trim()) throw new Error(`Missing release prerequisite: ${key}`);
  return env[key].trim();
}
function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("Release URLs must use HTTPS without credentials or fragments");
  }
  return url;
}
export function releaseConfig(mode, platform, env) {
  if (!["local", "signed"].includes(mode)) throw new Error("Choose local or signed release mode");
  const config = { bundle: { createUpdaterArtifacts: false } };
  if (mode === "local") {
    if (platform === "darwin") config.bundle.macOS = { signingIdentity: "-" };
    return config;
  }
  httpsUrl(requireValue(env, "MOVIBOX_UPDATE_ENDPOINT"));
  const pubkey = requireValue(env, "MOVIBOX_UPDATE_PUBLIC_KEY");
  const decoded = Buffer.from(pubkey, "base64").toString("utf8").trim().split(/\r?\n/);
  if (
    decoded.length !== 2 ||
    !decoded[0].startsWith("untrusted comment:") ||
    Buffer.from(decoded[1], "base64").length !== 42
  ) {
    throw new Error(
      "MOVIBOX_UPDATE_PUBLIC_KEY must be the base64 encoded Tauri .pub file contents",
    );
  }
  requireValue(env, "TAURI_SIGNING_PRIVATE_KEY");
  config.bundle.createUpdaterArtifacts = true;
  config.plugins = { updater: { pubkey } };
  if (platform === "darwin") {
    const identity = env.APPLE_SIGNING_IDENTITY?.trim();
    // The update key is what makes an update trusted. Without a Developer ID the app is signed
    // ad hoc: it updates itself, but macOS warns on the first open and it is not notarized.
    if (!identity) {
      config.bundle.macOS = { signingIdentity: "-" };
      return config;
    }
    if (!identity.startsWith("Developer ID Application:"))
      throw new Error("Distribution requires a Developer ID Application identity");
    const appleId = env.APPLE_ID && env.APPLE_PASSWORD && env.APPLE_TEAM_ID;
    const apiKey = env.APPLE_API_ISSUER && env.APPLE_API_KEY && env.APPLE_API_KEY_PATH;
    if (!appleId && !apiKey)
      throw new Error("Apple notarization credentials are required for a signed macOS release");
    config.bundle.macOS = { signingIdentity: identity, hardenedRuntime: true };
  }
  return config;
}
const DESKTOP = /^(darwin|linux|windows)-(aarch64|x86_64)$/;
const ANDROID = /^android-aarch64$/;
/** The updater artifact of each platform, and what its release file is called. */
const ARTIFACTS = [
  [/^darwin-/, /\.app\.tar\.gz$/, ".app.tar.gz"],
  [/^linux-/, /\.AppImage$/, ".AppImage"],
  [/^windows-/, /\.(exe|msi)$/, null],
  [ANDROID, /\.apk$/, ".apk"],
];
/** Phones read their own feed, so a desktop release and a phone release do not wait on each other. */
export const feedName = (platform) => (ANDROID.test(platform) ? "android.json" : "latest.json");

export function manifest(version, baseUrl, entries, read = readFileSync, notes = "") {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version))
    throw new Error("Invalid release version");
  const root = httpsUrl(baseUrl.endsWith("/") ? baseUrl : baseUrl + "/");
  const platforms = {};
  const sums = [];
  const names = new Set();
  for (const [platform, path] of entries) {
    if ((!DESKTOP.test(platform) && !ANDROID.test(platform)) || platforms[platform])
      throw new Error("Invalid or duplicate updater platform");
    if (feedName(platform) !== feedName(entries[0][0]))
      throw new Error("Desktop and Android updates are listed in separate feeds");
    const name = basename(path);
    if (names.has(name)) throw new Error("Updater filenames must be unique across platforms");
    names.add(name);
    const extension = ARTIFACTS.find(([family]) => family.test(platform))[1];
    if (!extension.test(name)) throw new Error("Wrong updater artifact type for platform");
    const signature = read(path + ".sig", "utf8").trim();
    if (
      !signature ||
      !Buffer.from(signature, "base64").toString("utf8").startsWith("untrusted comment:")
    )
      throw new Error("Missing or invalid updater signature");
    const bytes = read(path);
    sums.push(`${createHash("sha256").update(bytes).digest("hex")}  ${name}`);
    platforms[platform] = { signature, url: new URL(encodeURIComponent(name), root).href };
  }
  if (!entries.length) throw new Error("At least one signed artifact is required");
  const feed = { version, pub_date: new Date().toISOString(), platforms };
  if (notes.trim()) feed.notes = notes.trim();
  return { feed, checksums: sums.join("\n") + "\n" };
}

/**
 * Plans a release from what the build jobs uploaded: one folder per platform, named
 * `movibox-<platform>-signed`. Every file gets a name that says its version and platform, and the
 * one updater artifact of each platform is listed for the feed.
 */
export function collect(version, folders) {
  const copies = [];
  const entries = [];
  for (const [folder, files] of folders) {
    const platform = folder.match(/^movibox-(.+)-signed$/)?.[1];
    const kind = platform && ARTIFACTS.find(([family]) => family.test(platform));
    if (!kind) throw new Error(`Unexpected build folder: ${folder}`);
    const [, artifact, artifactEnding] = kind;
    const updaters = files.filter((file) => artifact.test(file));
    if (updaters.length !== 1 || !files.includes(updaters[0] + ".sig"))
      throw new Error(`${platform} needs exactly one signed updater artifact`);
    for (const file of files) {
      if (file.endsWith(".sig")) continue;
      const ending =
        file === updaters[0] && artifactEnding
          ? artifactEnding
          : (basename(file).match(/(-setup\.exe|\.[A-Za-z0-9]+)$/)?.[1] ?? "");
      const name = `MoviBox_${version}_${platform}${ending}`;
      if (copies.some((copy) => copy.name === name))
        throw new Error(`Two files of ${platform} would both be named ${name}`);
      copies.push({ from: join(folder, file), name });
      if (file === updaters[0]) {
        copies.push({ from: join(folder, file + ".sig"), name: name + ".sig" });
        entries.push([platform, name]);
      }
    }
  }
  if (!entries.length) throw new Error("No signed build was found");
  return { copies, entries };
}
function writeFeed(version, baseUrl, output, entries) {
  const { feed, checksums } = manifest(
    version,
    baseUrl,
    entries,
    readFileSync,
    process.env.MOVIBOX_RELEASE_NOTES ?? "",
  );
  const name = feedName(entries[0][0]);
  mkdirSync(output, { recursive: true });
  writeFileSync(resolve(output, name), JSON.stringify(feed, null, 2) + "\n");
  writeFileSync(
    resolve(output, name === "latest.json" ? "SHA256SUMS" : "SHA256SUMS.android"),
    checksums,
  );
}
function main(args) {
  if (args[0] === "config") {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const tauri = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
    const cargo = readFileSync("src-tauri/Cargo.toml", "utf8").match(
      /^version\s*=\s*"([^"]+)"/m,
    )?.[1];
    if (pkg.version !== tauri.version || pkg.version !== cargo)
      throw new Error("Package, Tauri and Cargo versions must match");
    const config = releaseConfig(args[1], process.platform, process.env);
    const output = "src-tauri/tauri.release.generated.json";
    writeFileSync(output, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    console.log(`Release preflight passed (${args[1]}); wrote ${output}`);
  } else if (args[0] === "manifest") {
    const [, version, baseUrl, output, ...paths] = args;
    if (!output)
      throw new Error(
        "Usage: release.mjs manifest VERSION HTTPS_BASE_URL OUTPUT_DIR PLATFORM=ARTIFACT ...",
      );
    const entries = paths.map((entry) => {
      const separator = entry.indexOf("=");
      if (separator < 1) throw new Error("Expected PLATFORM=ARTIFACT");
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    });
    writeFeed(version, baseUrl, output, entries);
    console.log("Wrote signed-artifact update feed and checksums. Nothing was published.");
  } else if (args[0] === "collect") {
    const [, version, baseUrl, builds, output] = args;
    if (!output)
      throw new Error("Usage: release.mjs collect VERSION HTTPS_BASE_URL BUILDS_DIR OUTPUT_DIR");
    const folders = readdirSync(builds, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => [
        entry.name,
        readdirSync(join(builds, entry.name), { recursive: true, withFileTypes: true })
          .filter((file) => file.isFile())
          .map((file) =>
            join(file.parentPath, file.name).slice(join(builds, entry.name).length + 1),
          ),
      ]);
    const { copies, entries } = collect(version, folders);
    mkdirSync(output, { recursive: true });
    for (const { from, name } of copies) copyFileSync(join(builds, from), resolve(output, name));
    writeFeed(
      version,
      baseUrl,
      output,
      entries.map(([platform, name]) => [platform, resolve(output, name)]),
    );
    console.log(`Collected ${copies.length} release files and their feed. Nothing was published.`);
  } else
    throw new Error(
      "Usage: release.mjs config local|signed, release.mjs manifest …, or release.mjs collect …",
    );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
