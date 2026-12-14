#include <openssl/core_names.h>
#include <openssl/evp.h>
#include <openssl/fips_names.h>
#include <openssl/indicator.h>
#include <openssl/params.h>
#include <openssl/self_test.h>
#include <openssl/provider.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define PROPERTIES "provider=fips,fips=yes"
#define QRED_MAX_INPUT (8u * 1024 * 1024 + 65536 + 4096)

typedef struct {
    const char *version, *name;
    size_t pub, sig;
} Profile;

static const Profile profiles[] = {
    {"6", "ML-DSA-65", 1952, 3309},
    {"7", "ML-DSA-44", 1312, 2420}
};

extern int allow_test_source, source_requested;
enum mode { VERIFY, IMPORTED, CONTROL };
static enum mode mode;
static OSSL_LIB_CTX *lib;
static OSSL_PROVIDER *provider;

static int fault, integrity_passed, pair_checked;

static int observe_self_test(const OSSL_PARAM params[], void *arg)
{
    const OSSL_PARAM *phase = OSSL_PARAM_locate_const(params, OSSL_PROV_PARAM_SELF_TEST_PHASE);
    const OSSL_PARAM *type = OSSL_PARAM_locate_const(params, OSSL_PROV_PARAM_SELF_TEST_TYPE);
    const OSSL_PARAM *desc = OSSL_PARAM_locate_const(params, OSSL_PROV_PARAM_SELF_TEST_DESC);
    (void)arg;
    if (!phase || !type || !phase->data || !type->data
        || phase->data_type != OSSL_PARAM_UTF8_STRING
        || type->data_type != OSSL_PARAM_UTF8_STRING || !strcmp(phase->data, OSSL_SELF_TEST_PHASE_FAIL))
        fault = 1;
    else if (!strcmp(phase->data, OSSL_SELF_TEST_PHASE_PASS)
             && !strcmp(type->data, OSSL_SELF_TEST_TYPE_MODULE_INTEGRITY))
        integrity_passed = 1;
    else if (!strcmp(phase->data, OSSL_SELF_TEST_PHASE_PASS)
             && !strcmp(type->data, OSSL_SELF_TEST_TYPE_PCT)
             && desc && desc->data_type == OSSL_PARAM_UTF8_STRING && desc->data
             && !strcmp(desc->data, OSSL_SELF_TEST_DESC_PCT_ML_DSA))
        pair_checked = 1;
    return 1;
}

static int reject_nonapproved(const char *type, const char *desc, const OSSL_PARAM params[])
{
    (void)type;
    (void)desc;
    (void)params;
    fault = 1;
    return 0;
}

static int healthy(void)
{
    char *name = NULL, *version = NULL;
    int running = 0, checks = 0, digest_checks = 0, drbg_checks = 0, ems = 0;
    OSSL_PARAM params[] = {
        OSSL_PARAM_utf8_ptr(OSSL_PROV_PARAM_NAME, &name, 0),
        OSSL_PARAM_utf8_ptr(OSSL_PROV_PARAM_VERSION, &version, 0),
        OSSL_PARAM_int(OSSL_PROV_PARAM_STATUS, &running),
        OSSL_PARAM_int(OSSL_PROV_PARAM_TLS1_PRF_EMS_CHECK, &ems),
        OSSL_PARAM_int(OSSL_PROV_PARAM_SECURITY_CHECKS, &checks),
        OSSL_PARAM_int(OSSL_PROV_PARAM_SIGNATURE_DIGEST_CHECK, &digest_checks),
        OSSL_PARAM_int(OSSL_PROV_PARAM_DRBG_TRUNC_DIGEST, &drbg_checks),
        OSSL_PARAM_END
    };
    return !fault && (allow_test_source || !source_requested)
        && OSSL_PROVIDER_get_params(provider, params) == 1
        && name && !strcmp(name, "OpenSSL FIPS Provider")
        && version && !strcmp(version, "3.5.9")
        && running == 1 && ems == 1 && checks == 1 && digest_checks == 1 && drbg_checks == 1
        && OSSL_PROVIDER_conf_get_bool(provider, OSSL_PROV_FIPS_PARAM_CONDITIONAL_ERRORS, 0) == 1
        && EVP_default_properties_is_fips_enabled(lib) == 1;
}

/* Security policy Table 13 uses the context of the completed service. */
static int approved(EVP_PKEY_CTX *key, EVP_MD_CTX *digest)
{
    int indicator = -1;
    OSSL_PARAM params[] = {
        OSSL_PARAM_int(OSSL_ALG_PARAM_FIPS_APPROVED_INDICATOR, &indicator),
        OSSL_PARAM_END
    };
    int read = key ? EVP_PKEY_CTX_get_params(key, params) : EVP_MD_CTX_get_params(digest, params);
    return read == 1 && OSSL_PARAM_modified(params) && indicator == 1;
}

static int hash(const unsigned char *data, size_t len, unsigned char *out)
{
    EVP_MD *md = EVP_MD_fetch(lib, "SHA256", PROPERTIES);
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    unsigned int size = 0;
    int ok = md && ctx && EVP_MD_get0_provider(md) == provider
        && EVP_DigestInit_ex2(ctx, md, NULL) == 1
        && EVP_DigestUpdate(ctx, data, len) == 1
        && EVP_DigestFinal_ex(ctx, out, &size) == 1 && size == 32
        && approved(NULL, ctx);
    EVP_MD_CTX_free(ctx);
    EVP_MD_free(md);
    return ok;
}

static int generate(const Profile *p, EVP_PKEY **key, unsigned char *out)
{
    EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_from_name(lib, p->name, PROPERTIES);
    size_t len = p->pub;
    int ok = ctx && EVP_PKEY_keygen_init(ctx) == 1
        && EVP_PKEY_generate(ctx, key) == 1 && approved(ctx, NULL)
        && EVP_PKEY_get0_provider(*key) == provider
        && EVP_PKEY_get_raw_public_key(*key, out, &len) == 1 && len == p->pub;
    EVP_PKEY_CTX_free(ctx);
    return ok;
}

static int signature(EVP_PKEY *key, const unsigned char *msg, size_t len,
                     unsigned char *sig, size_t size, int signing, unsigned char *valid)
{
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    EVP_PKEY_CTX *op = NULL;
    int ok = 0;
    if (!ctx || !key || EVP_PKEY_get0_provider(key) != provider)
        goto done;
    if (signing) {
        size_t actual = size;
        int deterministic = mode == IMPORTED;
        OSSL_PARAM options[] = {
            OSSL_PARAM_int(OSSL_SIGNATURE_PARAM_DETERMINISTIC, &deterministic),
            OSSL_PARAM_END
        };
        ok = EVP_DigestSignInit_ex(ctx, &op, NULL, lib, PROPERTIES, key, NULL) == 1
            && op && EVP_PKEY_CTX_get0_provider(op) == provider
            && EVP_PKEY_CTX_set_params(op, options) == 1
            && EVP_DigestSign(ctx, sig, &actual, msg, len) == 1
            && actual == size && approved(op, NULL);
    } else {
        if (EVP_DigestVerifyInit_ex(ctx, &op, NULL, lib, PROPERTIES, key, NULL) != 1
            || !op || EVP_PKEY_CTX_get0_provider(op) != provider)
            goto done;
        int result = EVP_DigestVerify(ctx, sig, size, msg, len);
        ok = (result == 0 || result == 1) && approved(op, NULL);
        *valid = result == 1;
    }
done:
    EVP_MD_CTX_free(ctx);
    return ok;
}

static int send_result(const unsigned char *result, size_t size)
{
    return healthy() && fwrite(result, 1, size, stdout) == size && fflush(stdout) == 0;
}

static int session(const Profile *p)
{
    EVP_PKEY *key = NULL;
    unsigned char *input = NULL;
    unsigned char out[3309], header[5], valid = 0;
    size_t len = 0;
    int ok = 0;
    if (!send_result((const unsigned char *)"R", 1))
        return 0;
    while (fread(header, 1, sizeof(header), stdin) == sizeof(header)) {
        len = ((uint32_t)header[1] << 24) | ((uint32_t)header[2] << 16)
              | ((uint32_t)header[3] << 8) | (uint32_t)header[4];
        if (len > QRED_MAX_INPUT)
            break;
        input = OPENSSL_malloc(len ? len : 1);
        if (!input || fread(input, 1, len, stdin) != len)
            break;
        size_t size = 0;
        switch (header[0]) {
        case 'D':
            if (!hash(input, len, out))
                goto done;
            size = 32;
            break;
        case 'G':
            if (mode != CONTROL || len || key || !generate(p, &key, out))
                goto done;
            size = p->pub;
            break;
        case 'I': {
            if (mode == VERIFY || len != 32 || key)
                goto done;
            OSSL_PARAM fields[] = {
                OSSL_PARAM_octet_string(OSSL_PKEY_PARAM_ML_DSA_SEED, input, len),
                OSSL_PARAM_END
            };
            EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_from_name(lib, p->name, PROPERTIES);
            pair_checked = 0;
            int imported = ctx && EVP_PKEY_fromdata_init(ctx) == 1 &&
                EVP_PKEY_fromdata(ctx, &key, EVP_PKEY_KEYPAIR, fields) == 1;
            EVP_PKEY_CTX_free(ctx);
            if (!imported || !pair_checked || !key || EVP_PKEY_get0_provider(key) != provider ||
                EVP_PKEY_get_octet_string_param(key, OSSL_PKEY_PARAM_PUB_KEY, out, sizeof(out), &size) != 1 ||
                size != p->pub)
                goto done;
            break;
        }
        case 'S':
            if (mode == VERIFY || !key || !len || !signature(key, input, len, out, p->sig, 1, NULL)
                || !signature(key, input, len, out, p->sig, 0, &valid) || !valid)
                goto done;
            size = p->sig;
            break;
        case 'V': {
            size_t offset = p->pub + p->sig;
            if (len <= offset)
                goto done;
            EVP_PKEY *pub = EVP_PKEY_new_raw_public_key_ex(lib, p->name, PROPERTIES, input, p->pub);
            int checked = signature(pub, input + offset, len - offset, input + p->pub, p->sig, 0, out);
            EVP_PKEY_free(pub);
            if (!checked)
                goto done;
            size = 1;
            break;
        }
        case 'Z':
            EVP_PKEY_free(key);
            key = NULL;
            out[0] = 'Z';
            size = 1;
            break;
        case 'Q':
            ok = !len && healthy();
            goto done;
        default:
            goto done;
        }
        OPENSSL_clear_free(input, len);
        input = NULL;
        if (!send_result(out, size))
            break;
    }
done:
    OPENSSL_clear_free(input, len);
    EVP_PKEY_free(key);
    return ok;
}

int main(int argc, char **argv)
{
    int ok = 0;
    const Profile *p = NULL;
    if (argc != 3)
        return 1;
    if (!strcmp(argv[1], "verify"))
        mode = VERIFY;
    else if (!strcmp(argv[1], "imported"))
        mode = IMPORTED;
    else if (!strcmp(argv[1], "control-deny"))
        mode = CONTROL;
    else if (!strcmp(argv[1], "control-source")) {
        mode = CONTROL;
        allow_test_source = 1;
    } else {
        return 1;
    }
    for (size_t i = 0; i < sizeof(profiles) / sizeof(profiles[0]); ++i)
        if (!strcmp(argv[2], profiles[i].version))
            p = &profiles[i];
    if (!p || !OPENSSL_init_crypto(OPENSSL_INIT_NO_LOAD_CONFIG, NULL))
        return 1;
    lib = OSSL_LIB_CTX_new();
    if (!lib)
        return 1;
    OSSL_SELF_TEST_set_callback(lib, observe_self_test, NULL);
    if (OSSL_PROVIDER_set_default_search_path(lib, ".") == 1
        && OSSL_LIB_CTX_load_config(lib, "base.cnf") == 1
        && (provider = OSSL_PROVIDER_load(lib, "fips")) != NULL
        && healthy() && OSSL_PROVIDER_self_test(provider) == 1 && integrity_passed) {
        /* Service callbacks begin after the provider's internal test vectors. */
        OSSL_INDICATOR_set_callback(lib, reject_nonapproved);
        ok = session(p);
    }
    if (provider && OSSL_PROVIDER_unload(provider) != 1)
        ok = 0;
    OSSL_LIB_CTX_free(lib);
    return ok ? 0 : 1;
}
