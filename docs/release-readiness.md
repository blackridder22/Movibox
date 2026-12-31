# Release readiness

## Implemented

- Native signed update checks at launch and once a day, progress/error feedback, signature verification before installation, and a safety recovery backup before restarting (the three newest are kept).
- Automatic install, on by default: a newer version found while MoviBox starts is installed right then, behind an "Updating MoviBox" dialog, and MoviBox restarts once. Found later in a session, it is only announced and installs at the next start, or at once from Settings › Updates. With "Install automatically" off, every install asks first.
- A version that MoviBox started to install and did not arrive at is not tried again by itself, so a failing install cannot restart the app in a loop; it stays available from Settings › Updates. The next version is tried again.
- Update feed and trusted public key are pinned at compilation using `MOVIBOX_UPDATE_ENDPOINT` and `MOVIBOX_UPDATE_PUBLIC_KEY`. Release URLs and redirect transport must be HTTPS. No unsigned fallback.
- An install no longer needs downloads or monitors paused: the restart is the one MoviBox already recovers from (downloads resume from their partial files, an interrupted monitor check runs again). No new monitor check starts while an update installs, and checks under way get up to a minute to finish. Debian/RPM users update through installers or their package manager; in-app Linux updates require AppImage.
- On Android the same check runs at launch and once a day. A newer version is downloaded on an unmetered network, verified against the same update key, and handed to Android, which installs it while the phone is idle and nothing is downloading, or at once from Settings › Updates. Android installs without a tap only from version 12 on and only after the person has turned on "Install unknown apps" for MoviBox; otherwise the update waits in Settings › Updates. `docs/android.md` describes it.
- `.github/workflows/tauri-build.yml` builds, by its `target` choice, either the Android package or the macOS ARM/Intel, Windows x64 and Linux ARM/x64 installers. Run with `signed`, it also names the files by version and platform, writes the update feed, and puts everything into a **draft** GitHub release. Publishing that draft is the step that makes installed apps update, and stays a person's decision. Obsolete Harbor media-binary downloads were removed.
- `scripts/release.mjs` checks version alignment and release prerequisites, collects the build outputs into release files, and generates updater manifests/checksums from detached-signature artifacts.
- `scripts/release-keys.sh` creates the update key and the Android signing key once, writes one encrypted backup file of them, shows their fingerprints, and can save them in the repository's settings. `restore` gets the keys back from that file.

## Local macOS build

```sh
export npm_config_manage_package_manager_versions=false
node scripts/release.mjs config local
pnpm tauri:build:linux-system --bundles app,dmg --config src-tauri/tauri.release.generated.json
```

The script name does not cross-compile. This produces an ad-hoc macOS build on macOS. Ad-hoc signing is not Developer ID signing or notarization.

## Distribution prerequisites

Two keys are needed before the first signed release, and `sh scripts/release-keys.sh` creates both. Run it once, in your own terminal. It asks you for the passwords, never shows them, keeps the keys outside the repository (`~/.movibox-release`) and offers to save them in the GitHub repository's settings.

- The **update key** signs every update, for computers and phones: `MOVIBOX_UPDATE_PUBLIC_KEY` as a variable, `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as secrets. An installed app only accepts updates signed with this key, so a lost key means every user has to install the next version by hand.
- The **Android signing key** signs the phone package: `ANDROID_KEYSTORE` (the key file, base64) and `ANDROID_KEYSTORE_PASSWORD` as secrets, and `ANDROID_KEY_ALIAS` as a variable only if the alias is not `movibox`. Android replaces an installed app only with a package signed by the same key, so a lost key means every phone has to uninstall MoviBox before it can install the next version. A package signed with any other key, such as a test package signed with Android's debug key, cannot be updated by a release either.

The script therefore also writes one encrypted backup file next to the key folder, `~/movibox-release-keys-DATE.tar.gz.enc`, under a password of its own, and ends with the keys' fingerprints. The Android fingerprint is the one `apksigner verify --print-certs` shows for a released package. Keep that file in two places, and its password where you keep the keys' passwords. GitHub's secrets cannot be read back, so they are not a backup. `sh scripts/release-keys.sh restore <backup file>` puts the keys back, on this computer or another one, and shows the fingerprints to compare.

Installed apps read the feed of the newest published release: `https://github.com/OWNER/REPO/releases/latest/download/latest.json` on a computer, `android.json` at the same place on a phone. The repository has to be public for that. Set the variables `MOVIBOX_UPDATE_ENDPOINT` and `MOVIBOX_ANDROID_UPDATE_ENDPOINT` only to serve the feeds from somewhere else; they must be HTTPS.

A Developer ID is optional. With `APPLE_CERTIFICATE` (base64 .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` (Developer ID Application), `APPLE_ID`, `APPLE_PASSWORD` (app-specific), and `APPLE_TEAM_ID` set as secrets, the workflow signs with it, notarizes, and checks the stapled app and Gatekeeper assessment. Without them the Mac app is signed ad hoc: it still updates itself, because an update is trusted for the update key's signature, but macOS warns when the app is first opened, and after each update it asks again before MoviBox may read its saved keys in the keychain. Local notarization can alternatively use Apple's API credentials.

Windows updater signatures authenticate updates but are **not Authenticode**. Windows installers still require a Windows certificate/signing service and verification on Windows before public distribution. Do not describe an unsigned installer as fully release-ready.

No production keys are invented by the app. Local builds clearly show that no feed is configured, and never update themselves.

## Release an update

1. Raise the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml` (the preflight refuses a mismatch), and push.
2. Run the "MoviBox installers" workflow on that branch with `signed` ticked, and choose what to build: `desktop` or `android`. "What is new" is optional; the app shows it before an update installs.
3. When it finishes, a draft release `vX.Y.Z` holds the files of that run. A desktop run brings the installers, the updater files with their signatures, `latest.json` and `SHA256SUMS`; an Android run brings the package, its signature, `android.json` and `SHA256SUMS.android`. Running the workflow again for the same version replaces the files it builds and leaves the others, so a desktop run and an Android run of one version fill the same draft. It refuses to touch a release that is already published.
4. Publish the draft, with "Set as the latest release" ticked. From then on installed apps find the version at their next check.

The desktop app and the phone app are built from their own branches, and the draft's tag points at the branch of the run that created it. A release that brings only the desktop files carries `android.json` over from the newest published release, and the other way round, so neither kind of app loses sight of its newest version. Publish the releases in the order of their versions: apps read the feeds of whichever release is marked as the latest.

The first release that can update itself is the first one built this way: older installs have no feed and are updated by hand one last time.

A debug build can rehearse the whole path before a release exists: built with `MOVIBOX_UPDATE_ENDPOINT=http://127.0.0.1:PORT/latest.json`, it reads the feed from the computer it runs on. A release build accepts nothing but HTTPS. `docs/android.md` has the same rehearsal for a phone emulator.

## Prepare an update feed by hand

The workflow does this for you. To do it elsewhere, collect one signed updater artifact per supported platform. Give each artifact a unique filename (including architecture) and rename its `.sig` file alongside it. macOS uses `.app.tar.gz`, Windows uses the NSIS `.exe`, Linux uses `.AppImage`. DMGs and DEBs are installers, not updater payloads.

```sh
node scripts/release.mjs manifest 1.0.0 https://YOUR-HOST/releases/1.0.0/ release-output \
  darwin-aarch64=/path/MoviBox-aarch64.app.tar.gz \
  linux-x86_64=/path/MoviBox-x86_64.AppImage
```

This writes `latest.json` and `SHA256SUMS` without publishing. Upload artifacts and signatures first, verify them, then publish the feed at the pinned endpoint. The installed client verifies the detached signature against its pinned key. The generator checks signature presence/shape, not cryptographic validity.

## Real Linux build on another host

`scripts/release.Dockerfile` provides Debian Bookworm, Rust 1.96, Node 24, pnpm 11.9 and native build dependencies. Copy the project without host `node_modules`/`target` directories or credentials into `/workspace` and run `pnpm install --frozen-lockfile`, `pnpm run setup:fonts`, `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`, then `pnpm tauri:build:linux-system --bundles deb`. Use a non-login shell (`bash -c`) so Cargo remains on PATH. This builds for the container architecture.

## Verification limits

See `docs/live-acceptance.md` for real TorBox acquisition evidence. Fixture tests cover stalled/processing/restart recovery and signed-update tamper rejection. An emulator rehearsal with debug packages covered the Android path: check, download, signature check, rejection of a tampered package, the "Install unknown apps" step, installation while idle and from Settings, and the notice afterwards. They do not establish public-feed deployment, production update installation, a run of the release workflow, Android versions older than 12 or a physical phone, Apple notarization, Windows runtime behavior, or playback correctness. Actual platform build and UI results are recorded separately during acceptance.

Primary references: [Tauri updater](https://v2.tauri.app/plugin/updater/), [macOS signing](https://v2.tauri.app/distribute/sign/macos/), [TorBox processing labels](https://support.torbox.app/en/articles/9835759-download-labels).
