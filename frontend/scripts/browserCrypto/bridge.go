//go:build js && wasm

// Browser-only test adapter. All inputs are disposable keys or public test data.
package main

import (
	"crypto/fips140"
	"crypto/sha256"
	"runtime/debug"
	"syscall/js"
)

func read(v js.Value) []byte {
	b := make([]byte, v.Length())
	js.CopyBytesToGo(b, v)
	return b
}

func send(b []byte) js.Value {
	v := js.Global().Get("Uint8Array").New(len(b))
	js.CopyBytesToJS(v, b)
	return v
}

func main() {
	info, ok := debug.ReadBuildInfo()
	if !ok {
		panic("no Go build information")
	}
	profile := ""
	for _, setting := range info.Settings {
		if setting.Key == "GOFIPS140" {
			profile = setting.Value
		}
	}
	js.Global().Set("reference", map[string]any{
		"toolchain": info.GoVersion,
		"profile":   profile,
		"enabled":   fips140.Enabled(),
		"enforced":  fips140.Enforced(),
		"version":   fips140.Version(),
		"publicKey": js.FuncOf(func(_ js.Value, a []js.Value) any {
			return send(publicKey(a[0].String(), read(a[1])))
		}),
		"sign": js.FuncOf(func(_ js.Value, a []js.Value) any {
			return send(sign(a[0].String(), read(a[1]), read(a[2])))
		}),
		"verify": js.FuncOf(func(_ js.Value, a []js.Value) any {
			return verify(a[0].String(), read(a[1]), read(a[2]), read(a[3]), read(a[4]))
		}),
		"digest": js.FuncOf(func(_ js.Value, a []js.Value) any {
			h := sha256.Sum256(read(a[0]))
			return send(h[:])
		}),
	})
	select {}
}
