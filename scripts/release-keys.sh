#!/bin/sh
# One-time setup of the key that signs MoviBox updates. Run it yourself, in a terminal:
#
#   sh scripts/release-keys.sh
#
# It creates the key outside the repository, asks you for its password, writes one encrypted
# backup file of it, and offers to save it in the GitHub repository's settings, where the
# "MoviBox installers" workflow reads it. It ends with the key's fingerprint. The passwords are
# typed by you and are never shown, stored in a file, or passed on a command line.
#
# Installed apps only accept updates signed with this key. Keep the backup file in two places,
# and its password where you keep the key's password: with the key lost, every user has to
# install the next version by hand.
#
# Running it again changes no key: it offers the backup file and GitHub again. To get the key
# back from a backup file, on this computer or another one:
#
#   sh scripts/release-keys.sh restore <backup file>
set -eu

KEYS="${MOVIBOX_KEYS:-$HOME/.movibox-release}"
KEY="$KEYS/update.key"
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
  echo "Fingerprint, to tell this key from any other:"
  if [ -f "$KEY.pub" ]; then
    echo "  update key   $(tr -d ' \n\r' <"$KEY.pub" | fingerprint)"
  fi
}

backup() {
  if ! command -v openssl >/dev/null 2>&1; then
    echo "openssl is not installed, so no backup file was written."
    return 0
  fi
  printf "Write an encrypted backup file of the key now? [Y/n] "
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
    echo "  secret TAURI_SIGNING_PRIVATE_KEY_PASSWORD: the password you chose"
    return 0
  fi
  printf "Save the key in the GitHub repository's settings now? [y/N] "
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
  echo "Type the key's password once more, for GitHub. It is not shown."
  gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD || return 1
  echo "Saved. The next run of the MoviBox installers workflow with signing on can use the key."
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
  if [ -e "$KEY" ]; then
    echo "There is a key in $KEYS already. Nothing was changed."
    exit 1
  fi
  folder
  echo "Type the backup file's password. It is not shown."
  if ! sealed -d -in "$FROM" | tar -xzf - -C "$KEYS"; then
    echo "The backup file could not be opened. Check its password."
    exit 1
  fi
  echo "The key is back in $KEYS."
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

backup
github || echo "Saving on GitHub did not finish. Run this again to retry."

echo
fingerprints
if [ -n "$WRITTEN" ]; then
  echo "The backup file is $WRITTEN"
  echo "Keep a copy of it in two places, and its password where you keep the key's password."
else
  echo "Copy the folder $KEYS somewhere safe."
fi
