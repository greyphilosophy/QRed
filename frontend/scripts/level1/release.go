//go:build js && wasm && release && !verifyonly

package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/subtle"
	"syscall/js"
)

const (
	magic      = "QRedKey1"
	headerSize = len(magic) + ed25519.PublicKeySize
	sealedSize = headerSize + 12 + ed25519.SeedSize + 16
)

func storageCipher(key []byte) cipher.AEAD {
	block, err := aes.NewCipher(key)
	if err != nil {
		panic("cipher")
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		panic("storage cipher")
	}
	return aead
}

func recoverSeed(checks *services, aead cipher.AEAD, data []byte) []byte {
	var seed []byte
	var err error
	checks.run("open", func() { seed, err = aead.Open(nil, nil, data[headerSize:], data[:headerSize]) })
	if err != nil || len(seed) != ed25519.SeedSize {
		panic("locked")
	}
	return seed
}

func runPrivate(op string, req js.Value, checks *services, result map[string]any) bool {
	message := read(req.Get("message"), 4096)
	defer clear(message)
	var private ed25519.PrivateKey
	switch op {
	case "enroll", "protect":
		if op == "enroll" {
			if len(message) != 0 {
				return false
			}
			var err error
			checks.run("generate", func() { _, private, err = ed25519.GenerateKey(nil) })
			if err != nil {
				return false
			}
		} else {
			if len(message) != ed25519.SeedSize {
				return false
			}
			checks.run("derive", func() { private = ed25519.NewKeyFromSeed(message) })
		}
		defer clear(private)
		header := make([]byte, headerSize)
		copy(header, magic)
		copy(header[len(magic):], private[ed25519.SeedSize:])
		key := make([]byte, 32)
		defer clear(key)
		checks.run("wrapping-key", func() {
			if _, err := rand.Read(key); err != nil {
				panic("randomness")
			}
		})
		aead := storageCipher(key)
		var sealed []byte
		checks.run("seal", func() { sealed = aead.Seal(nil, nil, private[:ed25519.SeedSize], header) })
		data := append(header, sealed...)
		recovered := recoverSeed(checks, aead, data)
		defer clear(recovered)
		if len(data) != sealedSize || subtle.ConstantTimeCompare(recovered, private[:ed25519.SeedSize]) != 1 {
			return false
		}
		result["bytes"] = output(data)
		result["secretKey"] = output(key)
	case "approve":
		if !bytes.HasPrefix(message, []byte("QRed public verification review v1\n")) &&
			!bytes.HasPrefix(message, []byte("QRed distribution review v1\n")) {
			return false
		}
		data := read(req.Get("signature"), sealedSize)
		if len(data) != sealedSize || !bytes.HasPrefix(data, []byte(magic)) {
			return false
		}
		key := read(req.Get("key"), 32)
		defer clear(key)
		if len(key) != 32 {
			return false
		}
		aead := storageCipher(key)
		seed := recoverSeed(checks, aead, data)
		defer clear(seed)
		checks.run("derive", func() { private = ed25519.NewKeyFromSeed(seed) })
		defer clear(private)
		pub := ed25519.PublicKey(data[len(magic):headerSize])
		if !bytes.Equal(private[ed25519.SeedSize:], pub) {
			return false
		}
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
