#!/bin/sh
# One-time setup of the keys that sign MoviBox releases. Run it yourself, in a terminal:
#
#   sh scripts/release-keys.sh
#
# It creates two keys outside the repository, asks you for their passwords, writes one encrypted
# backup file of them, and offers to save them in the GitHub repository's settings, where the
# "MoviBox installers" workflow reads them. It ends with the keys' fingerprints. The passwords are
# typed by you and are never shown, stored in a file, or passed on a command line.
#
# - The update key signs every update. Installed apps, on a computer or a phone, only accept an
#   update signed with it.
# - The Android key signs the phone package. Android replaces an installed app only with a
#   package signed by the same key.
#
# Keep the backup file in two places, and its password where you keep the keys' passwords. With
# the update key lost, every user has to install the next version by hand. With the Android key
# lost, phone users have to uninstall MoviBox before they can install the next version.
#
# Running it again changes no key: it offers the backup file and GitHub again. To get the keys
# back from a backup file, on this computer or another one:
#
#   sh scripts/release-keys.sh restore <backup file>
set -eu

KEYS="${MOVIBOX_KEYS:-$HOME/.movibox-release}"
KEY="$KEYS/update.key"
STORE="$KEYS/android-release.jks"
# The public half of the Android key, kept so that its fingerprint needs no password.
CERTIFICATE="$KEYS/android-release.cer"
ARCHIVE="$(dirname "$KEYS")/movibox-release-keys-$(date +%Y-%m-%d).tar.gz.enc"
WRITTEN=""
case "${2:-}" in
  /*) FROM="$2" ;;
  *) FROM="$PWD/${2:-}" ;;
esac

# Every setting is spelled out, so that any openssl opens what another one locked.
sealed() {
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 "$@"
}

fingerprint() {
  openssl dgst -sha256 | sed 's/^.*= *//'
}

fingerprints() {
  if ! command -v openssl >/dev/null 2>&1; then
    return 0
  fi
  echo "Fingerprints, to tell these keys from any others:"
  if [ -f "$KEY.pub" ]; then
    echo "  update key   $(tr -d ' \n\r' <"$KEY.pub" | fingerprint)"
  fi
  if [ -f "$CERTIFICATE" ]; then
    echo "  Android key  $(fingerprint <"$CERTIFICATE")"
  fi
}

backup() {
  if ! command -v openssl >/dev/null 2>&1; then
    echo "openssl is not installed, so no backup file was written."
    return 0
  fi
  printf "Write an encrypted backup file of the keys now? [Y/n] "
  read -r answer
  case "$answer" in
    n | N | no | No)
      echo "No backup file was written."
      return 0
      ;;
  esac
  echo "Choose a password for the backup file; openssl asks for it twice. It is not shown."
  # COPYFILE_DISABLE keeps macOS from adding its own hidden files to the archive.
  if COPYFILE_DISABLE=1 tar -czf - -C "$KEYS" . | sealed -salt -out "$ARCHIVE.part"; then
    mv "$ARCHIVE.part" "$ARCHIVE"
    chmod 600 "$ARCHIVE"
    WRITTEN="$ARCHIVE"
  else
    rm -f "$ARCHIVE.part"
    echo "No backup file was written. Run this again to retry."
  fi
}

github() {
  if ! command -v gh >/dev/null 2>&1; then
    echo "The gh command is not installed, so nothing was saved on GitHub."
    echo "Save these in the repository's settings (Secrets and variables > Actions):"
    echo "  variable MOVIBOX_UPDATE_PUBLIC_KEY: the contents of $KEY.pub"
    echo "  secret TAURI_SIGNING_PRIVATE_KEY: the contents of $KEY"
    echo "  secret TAURI_SIGNING_PRIVATE_KEY_PASSWORD: the update key's password"
    echo "  secret ANDROID_KEYSTORE: the output of: base64 < $STORE"
    echo "  secret ANDROID_KEYSTORE_PASSWORD: the Android key's password"
    return 0
  fi
  printf "Save the keys in the GitHub repository's settings now? [y/N] "
  read -r answer
  case "$answer" in
    y | Y | yes | Yes) ;;
    *)
      echo "Nothing was saved on GitHub. Run this again when you are ready."
      return 0
      ;;
  esac
  gh variable set MOVIBOX_UPDATE_PUBLIC_KEY <"$KEY.pub" || return 1
  gh secret set TAURI_SIGNING_PRIVATE_KEY <"$KEY" || return 1
  echo "Type the update key's password once more, for GitHub. It is not shown."
  gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD || return 1
  if [ -f "$STORE" ]; then
    base64 <"$STORE" | gh secret set ANDROID_KEYSTORE || return 1
    echo "Type the Android key's password once more, for GitHub. It is not shown."
    gh secret set ANDROID_KEYSTORE_PASSWORD || return 1
  fi
  echo "Saved. The next run of the MoviBox installers workflow with signing on can use the keys."
}

folder() {
  mkdir -p "$KEYS"
  chmod 700 "$KEYS"
}

cd "$(dirname "$0")/.."

if [ "${1:-}" = "restore" ]; then
  if [ ! -f "$FROM" ]; then
    echo "Name the backup file: sh scripts/release-keys.sh restore <backup file>"
    exit 1
  fi
  if [ -e "$KEY" ] || [ -e "$STORE" ]; then
    echo "There are keys in $KEYS already. Nothing was changed."
    exit 1
  fi
  folder
  echo "Type the backup file's password. It is not shown."
  if ! sealed -d -in "$FROM" | tar -xzf - -C "$KEYS"; then
    echo "The backup file could not be opened. Check its password."
    exit 1
  fi
  echo "The keys are back in $KEYS."
  fingerprints
  exit 0
fi

folder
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
if [ -f "$STORE" ] && [ ! -f "$CERTIFICATE" ] && command -v keytool >/dev/null 2>&1; then
  echo "Type the Android key's password once more, to read its fingerprint."
  keytool -exportcert -keystore "$STORE" -alias movibox -file "$CERTIFICATE" ||
    echo "The Android key's fingerprint was not read. Run this again to retry."
fi

backup
github || echo "Saving on GitHub did not finish. Run this again to retry."

echo
fingerprints
if [ -n "$WRITTEN" ]; then
  echo "The backup file is $WRITTEN"
  echo "Keep a copy of it in two places, and its password where you keep the keys' passwords."
else
  echo "Copy the folder $KEYS somewhere safe."
fi
