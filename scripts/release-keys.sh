#!/bin/sh
# One-time setup of the keys that sign MoviBox releases. Run it yourself, in a terminal:
#
#   sh scripts/release-keys.sh
#
# It creates two keys outside the repository, asks you for their passwords, and offers to save
# them in the GitHub repository's settings, where the "MoviBox installers" workflow reads them.
# The passwords are typed by you and are never shown, stored in a file, or passed on a command
# line.
#
# - The update key signs every update. Installed apps, on a computer or a phone, only accept an
#   update signed with it.
# - The Android key signs the phone package. Android replaces an installed app only with a
#   package signed by the same key.
#
# Keep a copy of the key folder somewhere safe. With the update key lost, every user has to
# install the next version by hand. With the Android key lost, phone users have to uninstall
# MoviBox before they can install the next version.
set -eu

KEYS="${MOVIBOX_KEYS:-$HOME/.movibox-release}"
KEY="$KEYS/update.key"
STORE="$KEYS/android-release.jks"

cd "$(dirname "$0")/.."
mkdir -p "$KEYS"
chmod 700 "$KEYS"

if [ -f "$KEY" ]; then
  echo "The update key already exists at $KEY and is kept as it is."
else
  echo "Creating the update key. Choose a password; you will be asked for it twice."
  pnpm tauri signer generate -w "$KEY"
  chmod 600 "$KEY"
  echo "The update key is at $KEY."
fi

if [ -f "$STORE" ]; then
  echo "The Android key already exists at $STORE and is kept as it is."
elif ! command -v keytool >/dev/null 2>&1; then
  echo "keytool is not installed (it comes with Java), so no Android key was created."
else
  echo "Creating the Android key. Choose a password; keytool asks for it twice."
  keytool -genkeypair -keystore "$STORE" -storetype PKCS12 -alias movibox \
    -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=MoviBox"
  chmod 600 "$STORE"
  echo "The Android key is at $STORE."
fi
echo "Copy the folder $KEYS somewhere safe."

if ! command -v gh >/dev/null 2>&1; then
  echo "The gh command is not installed, so nothing was saved on GitHub."
  echo "Save these in the repository's settings (Secrets and variables > Actions):"
  echo "  variable MOVIBOX_UPDATE_PUBLIC_KEY: the contents of $KEY.pub"
  echo "  secret TAURI_SIGNING_PRIVATE_KEY: the contents of $KEY"
  echo "  secret TAURI_SIGNING_PRIVATE_KEY_PASSWORD: the update key's password"
  echo "  secret ANDROID_KEYSTORE: the output of: base64 < $STORE"
  echo "  secret ANDROID_KEYSTORE_PASSWORD: the Android key's password"
  exit 0
fi

printf "Save the keys in the GitHub repository's settings now? [y/N] "
read -r answer
case "$answer" in
  y | Y | yes | Yes) ;;
  *)
    echo "Nothing was saved on GitHub. Run this again when you are ready."
    exit 0
    ;;
esac

gh variable set MOVIBOX_UPDATE_PUBLIC_KEY <"$KEY.pub"
gh secret set TAURI_SIGNING_PRIVATE_KEY <"$KEY"
echo "Type the update key's password once more, for GitHub. It is not shown."
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
if [ -f "$STORE" ]; then
  base64 <"$STORE" | gh secret set ANDROID_KEYSTORE
  echo "Type the Android key's password once more, for GitHub. It is not shown."
  gh secret set ANDROID_KEYSTORE_PASSWORD
fi
echo "Saved. The next run of the MoviBox installers workflow with signing on can use the keys."
