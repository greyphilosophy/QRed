#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${OPENSSL_BUILD:?Set the path to the experimental OpenSSL 3.5.9 build}"
: "${UNKERNEL_DIST:?Set the path to the reviewed unkernel dist directory}"
: "${AARCH64_LIB:?Set the path to the AArch64 runtime libraries}"
target=${1:-arm64}
out=../../../test-artifacts/browser-entropy
case "$target" in
  arm64) compiler=aarch64-linux-gnu-gcc ;;
  x64) compiler=gcc; out+=-x64 ;;
  *) echo "Expected arm64 or x64" >&2; exit 1 ;;
esac
mkdir -p "$out"
rm -f "$out/evidence.json" "$out/build.json"
guest=$(mktemp -d)
trap 'rm -rf "$guest"' EXIT
cp -L "$AARCH64_LIB"/{ld-linux-aarch64.so.1,libc.so.6,libgcc_s.so.1} "$guest"
cp base.cnf "$guest"
if [[ $target == x64 ]]; then
  : "${OPENSSL_STAGE:?Set the path to the staged native installation}"
  : "${BOX64:?Set the path to the arm64 Box64 executable}"
  : "${UTIL_LINUX:?Set the path to the extracted arm64 util-linux and libsmartcols1 packages}"
  cmp "$OPENSSL_BUILD/providers/fips.so" "$OPENSSL_STAGE/usr/local/lib64/ossl-modules/fips.so"
  (
    cd "$OPENSSL_STAGE/usr/local"
    export LD_LIBRARY_PATH="$PWD/lib64" OPENSSL_CONF=/dev/null OPENSSL_MODULES="$PWD/lib64/ossl-modules"
    ./bin/openssl version -v
    ./bin/openssl fipsinstall -pedantic -verify -module "$OPENSSL_MODULES/fips.so" -in ssl/fipsmodule.cnf
  )
  cp "$OPENSSL_STAGE/usr/local/"{lib64/ossl-modules/fips.so,ssl/fipsmodule.cnf} "$guest"
  cp -L "$AARCH64_LIB"/{libm.so.6,libpthread.so.0,libdl.so.2,librt.so.1,libutil.so.1,libresolv.so.2} "$guest"
  cp "$BOX64" "$guest/box64"
  cp "$UTIL_LINUX/usr/bin/lscpu" "$guest/lscpu.bin"
  cp -L "$UTIL_LINUX/usr/lib/aarch64-linux-gnu/libsmartcols.so.1" "$guest"
  printf '%s\n' '#!/bin/sh' 'exec ./ld-linux-aarch64.so.1 --library-path . ./lscpu.bin "$@"' > "$guest/lscpu"
  chmod +x "$guest/lscpu"
else
  cp "$OPENSSL_BUILD/providers/fips.so" "$guest"
fi
cc=("$compiler" -O2 -Wall -Wextra -Werror "-I$OPENSSL_BUILD/include")
link=("$OPENSSL_BUILD/libcrypto.a" -Wl,--wrap=ossl_rand_get_entropy,--wrap=ossl_rand_get_user_entropy,--wrap=ossl_rand_get_nonce,--wrap=ossl_rand_get_user_nonce,--wrap=getentropy -ldl -pthread)
"${cc[@]}" -o "$guest/probe" provider.c source.c "${link[@]}"
"${cc[@]}" -o "$guest/diagnostic" source.c "$OPENSSL_BUILD"/apps/lib/openssl-bin-*.o \
  "$OPENSSL_BUILD"/apps/openssl-bin-*.o "$OPENSSL_BUILD/apps/libapps.a" "$OPENSSL_BUILD/libssl.a" "${link[@]}"
tar --sort=name --owner=0 --group=0 --mtime=@0 -cf "$out/guest.tar" -C "$guest" .
node build.mjs "$guest" "$target"
