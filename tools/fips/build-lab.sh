#!/bin/sh
# Reproducible disposable Linux build for exercising the integration.
set -eu
umask 077
archive=$(realpath "${1:?Provide the OpenSSL 3.5.9 release archive}")
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
cd "$here"
expected=603f5602e2eef00d77fbd429d34dcd5822bb301757a1bc9cdb24c670f1eb859a
if [ "$(sha256sum < "$archive")" != "$expected  -" ]; then
  echo "OpenSSL 3.5.9 source digest mismatch" >&2
  exit 1
fi
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
tar -xzf "$archive" -C "$temp"
(
  cd "$temp/openssl-3.5.9"
  ./Configure enable-fips
  make -s -j"${JOBS:-4}" build_sw
  make -s install_fips DESTDIR="$temp/staged"
  cp providers/fips.so "$temp/"
  ./util/wrap.pl apps/openssl fipsinstall -pedantic -module "$temp/fips.so" -out "$temp/fipsmodule.cnf"
  ./util/wrap.pl apps/openssl fipsinstall -pedantic -verify -module "$temp/fips.so" -in "$temp/fipsmodule.cnf"
  compile_helper() {
    cc -std=c11 -Wall -Wextra -Werror -O2 -Iinclude "$here/provider.c" "$@" libcrypto.a -ldl -pthread
  }
  compile_helper -o "$temp/provider"
  compile_helper -o "$temp/faults" "$here/faults.c" -Wl,--wrap=EVP_MD_CTX_get_params \
    -Wl,--wrap=EVP_PKEY_CTX_get_params -Wl,--wrap=OSSL_PROVIDER_self_test
)
mkdir -p build
mv "$temp/provider" "$temp/faults" "$temp/fips.so" "$temp/fipsmodule.cnf" build/
