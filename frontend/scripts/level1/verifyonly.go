//go:build js && wasm && verifyonly

package main

import "syscall/js"

func runPrivate(string, js.Value, *services, map[string]any) bool { return false }
