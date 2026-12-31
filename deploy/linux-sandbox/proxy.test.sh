#!/bin/sh
set -eu
entry=$(dirname "$0")/entrypoint.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/hh-runtime" <<'SH'
#!/bin/sh
set -eu
[ "${HTTP_PROXY-}" = "$EXPECT_HTTP" ] && [ "${http_proxy-}" = "$EXPECT_HTTP" ] || exit 1
[ "${HTTPS_PROXY-}" = "$EXPECT_HTTPS" ] && [ "${https_proxy-}" = "$EXPECT_HTTPS" ] || exit 1
[ "$NO_PROXY" = "$no_proxy" ]
[ "$NO_PROXY" = "127.0.0.1,localhost,::1,[::1],extra.example.com,api.example.com" ]
[ -z "$EXPECT_HTTP" ] || [ "$NODE_USE_ENV_PROXY" = 1 ]
# Both proxy endpoints in the loopback case are unreachable.
if [ "$EXPECT_HTTP" = http://127.0.0.1:1 ]; then
  node -e '
    const server = require("node:http").createServer((req, res) => res.end("direct"));
    server.listen(0, "127.0.0.1", async () => {
      try {
        const url = "http://127.0.0.1:" + server.address().port + "/auth/callback";
        require("node:assert/strict").equal(await (await fetch(url)).text(), "direct");
      } finally { server.close(); }
    });'
fi
SH
chmod +x "$tmp/hh-runtime"
check() {
  http=$1 https=$2
  shift 2
  env -i PATH="$tmp:$PATH" HH_DATA_DIR="$tmp/data" HH_GATEWAY_EXPOSURE=loopback \
    EXPECT_HTTP="$http" EXPECT_HTTPS="$https" NO_PROXY='localhost, extra.example.com' \
    no_proxy='EXTRA.example.com,api.example.com' "$@" sh "$entry"
}
a=http://proxy.example.com:3128
b=http://other.example.com:3128
check '' ''
check "$a" "$a" HH_OUTBOUND_PROXY="$a"
check "$a" "$b" HTTP_PROXY="$a" https_proxy="$b"
check "$b" "$b" HTTPS_PROXY="$b" HH_OUTBOUND_PROXY="$a"
check '' '' HH_OUTBOUND_PROXY=none
check '' '' HH_OUTBOUND_PROXY=off HTTP_PROXY="$a" https_proxy="$b"
check http://127.0.0.1:1 http://127.0.0.1:1 http_proxy=http://127.0.0.1:1
