# MoviBox on Android

The Android app is the same MoviBox: the same interface code, the same Rust queue, search and
monitoring. This page lists what a phone does differently, how to build the package, and what has
been tested.

## What is different on a phone

| Area                        | On a phone                                                                                                                                                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout                      | The phone layout (bottom dock, full-screen pages and sheets). It is used whenever the window is narrower than 960 px.                                                                                                                     |
| Saved keys                  | Sealed with a key held by the Android Keystore and kept in MoviBox's private storage. They are never written to settings, logs, backups or exports. Uninstalling MoviBox removes them.                                                    |
| Where videos go             | MoviBox's own folder on the phone's shared storage: `Android/data/app.movibox/files/Download/MoviBox`. There is no folder to choose. **Android deletes this folder when MoviBox is uninstalled.**                                         |
| Removing a file             | A phone has no Trash. Removing a library file deletes it for good, and the confirmation says so.                                                                                                                                          |
| Play                        | Hands the one file to the video player app you choose, with permission to read that file only. A player opened this way cannot see a subtitle file lying next to the video.                                                               |
| Downloads in the background | A permanent notification ("1 download in progress") keeps MoviBox running while it downloads, with the screen off too. Swiping MoviBox away from the recent apps stops the downloads; they resume where they were when you open it again. |
| Notifications               | Android asks for permission when your first download starts.                                                                                                                                                                              |
| Free space                  | New installs keep 2 GB free instead of the desktop's 10 GB. You can change it in Settings.                                                                                                                                                |
| Back button                 | Closes what is open, then goes back a page, then puts MoviBox in the background. An on-screen back control steps back the same way, so Back does not reopen a page you closed.                                                            |
| Backups                     | "Save a copy…" and "Open a backup" use Android's own file picker. Android's cloud backup and phone-to-phone transfer are switched off for MoviBox.                                                                                        |
| Updates                     | Install the newer package over the old one. Library and settings stay, as long as both packages are signed with the same key.                                                                                                             |

Not on a phone: start at sign-in, the tray icon, keyboard shortcuts, "Show in folder", and the
older built-in torrent engine. Downloads on a phone go through your debrid provider.

Android 15 and later let this kind of background work run for about six hours a day while the app
is out of sight. After that Android stops it and the downloads wait until MoviBox is opened.

## Building the package

You need the Android SDK (platform 36 and build-tools), the Android NDK, Java 17 or later, and
the Rust target for the phones you build for:

```bash
rustup target add aarch64-linux-android
export ANDROID_HOME="$HOME/Library/Android/sdk"
export NDK_HOME="$ANDROID_HOME/ndk/<version>"
export JAVA_HOME="<path to a JDK 17 or later>"
```

Then, from the repository root:

```bash
pnpm install
pnpm tauri android build --apk --target aarch64
```

Start the Tauri command through `pnpm`, as shown: the Android project calls it back the same way.
The package is written to
`src-tauri/gen/android/app/build/outputs/apk/universal/release/`. A build made for a phone leaves
out the older desktop interface and its images.

`pnpm tauri android dev` runs the app on a connected phone or a running emulator with live reload.

### Signing

Android installs only signed packages, and replaces an installed app only with a package signed
by the same key. To sign releases with your own key, create one once:

```bash
keytool -genkey -v -keystore ~/movibox-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias movibox
```

and describe it in `src-tauri/gen/android/keystore.properties`, which Git ignores:

```properties
keyAlias=movibox
password=<the password you chose>
storeFile=/Users/<you>/movibox-release.jks
```

Keep the key file and its password safe and out of the repository. Without this file the release
package comes out unsigned (`app-universal-release-unsigned.apk`). For a test on your own phone it
can be signed with Android's debug key:

```bash
"$ANDROID_HOME"/build-tools/<version>/apksigner sign \
  --ks ~/.android/debug.keystore --ks-pass pass:android \
  --out MoviBox-test.apk app-universal-release-unsigned.apk
```

A package signed with the debug key cannot later be replaced by one signed with your own key.
Android asks you to uninstall first, and that deletes MoviBox's data and its video folder. Save a
copy of your library (Settings → Backup) and move your videos before switching keys.

## The Android code

- `src-tauri/gen/android/` is the Android project. `DevicePlugin.kt`, `KeyVault.kt` and
  `TransferService.kt` are MoviBox's own; the rest is generated by Tauri.
- `src-tauri/src/moviebox/device.rs` is the Rust side of those three files. It is compiled only
  for Android.
- `src/moviebox/device.ts` tells the interface which kind of device it runs on, and
  `src/moviebox/back.ts` handles the Back button.
- Desktop-only parts (tray, updater, start at sign-in, window state, the torrent engine) are left
  out of the Android build in `src-tauri/src/lib.rs` and `src-tauri/Cargo.toml`.
