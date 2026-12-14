#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${OPENSSL_BUILD:?Set the path to the experimental OpenSSL 3.5.9 build}"
: "${UNKERNEL_DIST:?Set the path to the reviewed unkernel dist directory}"
: "${AARCH64_LIB:?Set the path to the AArch64 runtime libraries}"
out=../../../test-artifacts/browser-entropy
mkdir -p "$out"
rm -f "$out/evidence.json" "$out/build.json"
guest=$(mktemp -d)
trap 'rm -rf "$guest"' EXIT
cp -L "$AARCH64_LIB"/{ld-linux-aarch64.so.1,libc.so.6,libgcc_s.so.1} "$guest"
cp "$OPENSSL_BUILD/providers/fips.so" base.cnf "$guest"
cc=(aarch64-linux-gnu-gcc -O2 -Wall -Wextra -Werror "-I$OPENSSL_BUILD/include")
link=("$OPENSSL_BUILD/libcrypto.a" -Wl,--wrap=ossl_rand_get_entropy,--wrap=ossl_rand_get_user_entropy,--wrap=ossl_rand_get_nonce,--wrap=ossl_rand_get_user_nonce,--wrap=getentropy -ldl -pthread)
"${cc[@]}" -o "$guest/probe" provider.c source.c "${link[@]}"
"${cc[@]}" -o "$guest/diagnostic" source.c "$OPENSSL_BUILD"/apps/lib/openssl-bin-*.o \
  "$OPENSSL_BUILD"/apps/openssl-bin-*.o "$OPENSSL_BUILD/apps/libapps.a" "$OPENSSL_BUILD/libssl.a" "${link[@]}"
tar --sort=name --owner=0 --group=0 --mtime=@0 -cf "$out/guest.tar" -C "$guest" .
node build.mjs "$guest"
