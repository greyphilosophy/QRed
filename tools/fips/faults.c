/* Linked only into the negative-control executable. Exercise the same C caller
 * even when libcrypto succeeds but omits or denies the service indicator. */
#include <openssl/core_names.h>
#include <openssl/evp.h>
#include <openssl/params.h>
#include <openssl/provider.h>
#include <stdlib.h>
#include <string.h>

int __real_EVP_MD_CTX_get_params(EVP_MD_CTX *ctx, OSSL_PARAM params[]);
int __real_EVP_PKEY_CTX_get_params(EVP_PKEY_CTX *ctx, OSSL_PARAM params[]);
int __real_OSSL_PROVIDER_self_test(const OSSL_PROVIDER *p);

static int inject(const char *operation, OSSL_PARAM params[])
{
    const char *target = getenv("FAULT_TARGET");
    OSSL_PARAM *indicator = OSSL_PARAM_locate(params, OSSL_ALG_PARAM_FIPS_APPROVED_INDICATOR);
    if (!target || strcmp(target, operation) || !indicator)
        return 0;
    if (getenv("DENY"))
        OSSL_PARAM_set_int(indicator, 0);
    return 1;
}

int __wrap_EVP_MD_CTX_get_params(EVP_MD_CTX *ctx, OSSL_PARAM params[])
{
    return inject("digest", params) || __real_EVP_MD_CTX_get_params(ctx, params);
}

int __wrap_EVP_PKEY_CTX_get_params(EVP_PKEY_CTX *ctx, OSSL_PARAM params[])
{
    int op = EVP_PKEY_CTX_get_operation(ctx);
    const char *target = op == EVP_PKEY_OP_KEYGEN ? "keygen"
        : (op == EVP_PKEY_OP_SIGN || op == EVP_PKEY_OP_SIGNCTX) ? "sign" : "verify";
    return inject(target, params) || __real_EVP_PKEY_CTX_get_params(ctx, params);
}

int __wrap_OSSL_PROVIDER_self_test(const OSSL_PROVIDER *p)
{
    const char *target = getenv("FAULT_TARGET");
    return __real_OSSL_PROVIDER_self_test(p) && !(target && !strcmp(target, "self-test"));
}
