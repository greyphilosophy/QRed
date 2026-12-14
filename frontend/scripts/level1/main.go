//go:build js && wasm

// One invocation per worker. The only output is a fully checked response.
package main

import (
	"crypto/ed25519"
	"crypto/fips140"
	"crypto/qredindicator"
	"crypto/sha256"
	"runtime/debug"
	"syscall/js"
)

func configured() bool {
	info, ok := debug.ReadBuildInfo()
	if !ok || info.GoVersion != "go1.26.7" || !fips140.Enabled() || !fips140.Enforced() || fips140.Version() != "v1.0.1" {
		return false
	}
	for _, setting := range info.Settings {
		if setting.Key == "GOFIPS140" {
			return setting.Value == "v1.0.1"
		}
	}
	return false
}

func read(value js.Value, limit int) []byte {
	if !value.InstanceOf(js.Global().Get("Uint8Array")) || value.Length() > limit {
		panic("invalid input")
	}
	b := make([]byte, value.Length())
	js.CopyBytesToGo(b, value)
	return b
}

func output(b []byte) js.Value {
	value := js.Global().Get("Uint8Array").New(len(b))
	js.CopyBytesToJS(value, b)
	return value
}

type services []any

func (s *services) run(name string, operation func()) {
	qredindicator.Reset()
	if qredindicator.Approved() {
		panic("indicator reset")
	}
	operation()
	if !qredindicator.Approved() {
		panic("service unavailable")
	}
	*s = append(*s, name)
}

func main() {
	if !configured() {
		return
	}
	req := js.Global().Get("request")
	op := req.Get("op").String()
	var checks services
	result := map[string]any{"op": op, "version": fips140.Version(), "enabled": fips140.Enabled(), "enforced": fips140.Enforced()}
	switch op {
	case "digest":
		message := read(req.Get("message"), 128<<20)
		defer clear(message)
		var digest [32]byte
		checks.run("digest", func() { digest = sha256.Sum256(message) })
		result["bytes"] = output(digest[:])
	case "verify":
		public := read(req.Get("key"), ed25519.PublicKeySize)
		sig := read(req.Get("signature"), ed25519.SignatureSize)
		if len(public) != ed25519.PublicKeySize || len(sig) != ed25519.SignatureSize {
			return
		}
		message := read(req.Get("message"), 9<<20)
		defer clear(message)
		var valid bool
		checks.run("verify", func() { valid = ed25519.Verify(public, message, sig) })
		result["valid"] = valid
	default:
		if !runPrivate(op, req, &checks, result) {
			return
		}
	}
	result["approved"] = []any(checks)
	js.Global().Set("response", result)
}
