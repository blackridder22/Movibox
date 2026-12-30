#!/bin/sh
# One-time setup of the key that signs MoviBox updates. Run it yourself, in a terminal:
#
#   sh scripts/release-keys.sh
#
# It creates the key outside the repository, asks you for its password, and offers to save it in
# the GitHub repository's settings, where the "MoviBox installers" workflow reads it. The password
# is typed by you and is never shown, stored in a file, or passed on a command line.
#
# Installed apps only accept updates signed with this key. Keep a copy of the key folder somewhere
# safe: with the key lost, every user has to install the next version by hand.
set -eu

KEYS="${MOVIBOX_KEYS:-$HOME/.movibox-release}"
KEY="$KEYS/update.key"

cd "$(dirname "$0")/.."
mkdir -p "$KEYS"
chmod 700 "$KEYS"

if [ -f "$KEY" ]; then
  echo "The update key already exists at $KEY and is kept as it is."
else
  echo "Creating the update key. Choose a password; you will be asked for it twice."
  pnpm tauri signer generate -w "$KEY"
  chmod 600 "$KEY"
  echo "The update key is at $KEY. Copy the folder $KEYS somewhere safe."
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "The gh command is not installed, so nothing was saved on GitHub."
  echo "Save these in the repository's settings (Secrets and variables > Actions):"
  echo "  variable MOVIBOX_UPDATE_PUBLIC_KEY: the contents of $KEY.pub"
  echo "  secret TAURI_SIGNING_PRIVATE_KEY: the contents of $KEY"
  echo "  secret TAURI_SIGNING_PRIVATE_KEY_PASSWORD: the password you chose"
  exit 0
fi

printf "Save the key in the GitHub repository's settings now? [y/N] "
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
echo "Type the key's password once more, for GitHub. It is not shown."
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
echo "Saved. The next run of the MoviBox installers workflow with signing on can use the key."
