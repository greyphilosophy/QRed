//go:build js && wasm && candidate

package main

import "crypto/ed25519"

func privateKey(name string, seed []byte) ed25519.PrivateKey {
	defer clear(seed)
	if name != "Ed25519" {
		panic("unsupported algorithm")
	}
	return ed25519.NewKeyFromSeed(seed)
}

func publicKey(name string, seed []byte) []byte {
	key := privateKey(name, seed)
	defer clear(key)
	return key.Public().(ed25519.PublicKey)
}

func sign(name string, seed, msg []byte) []byte {
	key := privateKey(name, seed)
	defer clear(key)
	return ed25519.Sign(key, msg)
}

func verify(name string, pub, msg, sig, ctx []byte) bool {
	return name == "Ed25519" && len(ctx) == 0 && len(pub) == ed25519.PublicKeySize &&
		ed25519.Verify(pub, msg, sig)
}
