/* Diagnostic caller only. Link against the static core, never the provider. */
#include <openssl/types.h>
#include <stdio.h>

int allow_test_source;
int source_requested;

#define TRACE_ENTROPY(name)                                                     \
    extern size_t __real_##name(OSSL_LIB_CTX *, unsigned char **, int, size_t, size_t); \
    size_t __wrap_##name(OSSL_LIB_CTX *ctx, unsigned char **out, int bits, size_t lo, size_t hi) \
    {                                                                          \
        source_requested = 1;                                                  \
        fprintf(stderr, "entropy %d %s\n", bits, allow_test_source ? "test" : "denied"); \
        if (!allow_test_source) {                                              \
            *out = NULL;                                                       \
            return 0;                                                          \
        }                                                                      \
        return __real_##name(ctx, out, bits, lo, hi);                          \
    }

#define TRACE_NONCE(name)                                                      \
    extern size_t __real_##name(OSSL_LIB_CTX *, unsigned char **, size_t, size_t, const void *, size_t); \
    size_t __wrap_##name(OSSL_LIB_CTX *ctx, unsigned char **out, size_t lo, size_t hi, const void *salt, size_t n) \
    {                                                                          \
        source_requested = 1;                                                  \
        fprintf(stderr, "nonce %s\n", allow_test_source ? "test" : "denied");  \
        if (!allow_test_source) {                                              \
            *out = NULL;                                                       \
            return 0;                                                          \
        }                                                                      \
        return __real_##name(ctx, out, lo, hi, salt, n);                       \
    }

TRACE_ENTROPY(ossl_rand_get_user_entropy)
TRACE_ENTROPY(ossl_rand_get_entropy)
TRACE_NONCE(ossl_rand_get_user_nonce)
TRACE_NONCE(ossl_rand_get_nonce)

extern int __real_getentropy(void *, size_t);
int __wrap_getentropy(void *data, size_t length)
{
    int result = __real_getentropy(data, length);
    source_requested = 1;
    fprintf(stderr, "os %zu %d\n", length, result);
    return result;
}
