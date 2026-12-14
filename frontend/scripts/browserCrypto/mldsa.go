//go:build js && wasm && !candidate && go1.27

package main

import "crypto/mldsa"

func params(name string) mldsa.Parameters {
	switch name {
	case "ML-DSA-44":
		return mldsa.MLDSA44()
	case "ML-DSA-65":
		return mldsa.MLDSA65()
	default:
		panic("unsupported parameter set")
	}
}

func privateKey(name string, seed []byte) *mldsa.PrivateKey {
	defer clear(seed)
	key, err := mldsa.NewPrivateKey(params(name), seed)
	if err != nil {
		panic(err)
	}
	return key
}

func publicKey(name string, seed []byte) []byte {
	return privateKey(name, seed).PublicKey().Bytes()
}

func sign(name string, seed, msg []byte) []byte {
	sig, err := privateKey(name, seed).Sign(nil, msg, nil)
	if err != nil {
		panic(err)
	}
	return sig
}

func verify(name string, pub, msg, sig, ctx []byte) bool {
	key, err := mldsa.NewPublicKey(params(name), pub)
	return err == nil && mldsa.Verify(key, msg, sig, &mldsa.Options{Context: string(ctx)}) == nil
}
