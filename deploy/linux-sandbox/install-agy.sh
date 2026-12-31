#!/bin/sh
set -eu
base=${AGY_BASE:-https://storage.googleapis.com/antigravity-public/antigravity-cli}
case "$(uname -m)" in
  x86_64) path=linux-x64/cli_linux_x64.tar.gz
    hash=ec5844c3130cd78b9ccdb10ec9bf6f6ec960933b4cc3efe7c23c6a80b4635591d2a4b3cc9d8e25c5afe0b60adddca3452cbea67112bade42f09240ad5e1d3272 ;;
  aarch64|arm64) path=linux-arm/cli_linux_arm64.tar.gz
    hash=4ccca64dd7eb8aafcc0513350f4d7f3b46c71c2a71751eca329a0c492b4c59fe627d9e741786dcba0fb02c70143747392eb1380573ce0629690868afee409265 ;;
  *) exit 1 ;;
esac
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl --retry 2 --max-time 180 -fsSL "$base/1.6.4-4620199824064512/$path" -o "$tmp/cli.tgz"
echo "$hash  $tmp/cli.tgz" | sha512sum -c -
tar xzf "$tmp/cli.tgz" -C "$tmp" antigravity
install -m 0755 "$tmp/antigravity" "$1/agy"
