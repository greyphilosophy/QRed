//go:build js && wasm && !verifyonly && !release

package main

import (
	"crypto/ed25519"
	"syscall/js"
)

func runPrivate(op string, req js.Value, checks *services, result map[string]any) bool {
	switch op {
	case "generate":
		var public ed25519.PublicKey
		var private ed25519.PrivateKey
		var err error
		checks.run("generate", func() { public, private, err = ed25519.GenerateKey(nil) })
		if err != nil {
			return false
		}
		defer clear(private)
		result["publicKey"] = output(public)
		result["secretKey"] = output(private[:ed25519.SeedSize])
	case "derive", "sign":
		seed := read(req.Get("key"), ed25519.SeedSize)
		defer clear(seed)
		if len(seed) != ed25519.SeedSize {
			return false
		}
		var private ed25519.PrivateKey
		checks.run("derive", func() { private = ed25519.NewKeyFromSeed(seed) })
		defer clear(private)
		pub := private.Public().(ed25519.PublicKey)
		if op == "derive" {
			result["bytes"] = output(pub)
			break
		}
		message := read(req.Get("message"), 9<<20)
		defer clear(message)
		var sig []byte
		checks.run("sign", func() { sig = ed25519.Sign(private, message) })
		var valid bool
		checks.run("verify", func() { valid = ed25519.Verify(pub, message, sig) })
		if !valid {
			return false
		}
		result["bytes"] = output(sig)
	default:
		return false
	}
	return true
}
