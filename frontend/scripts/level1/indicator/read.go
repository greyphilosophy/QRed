// Package qredindicator exposes only the reset and query calls from section 4.3.
// It is a separate caller outside the vendor's cryptographic module.
package qredindicator

import "crypto/internal/fips140"

func Reset()         { fips140.ResetServiceIndicator() }
func Approved() bool { return fips140.ServiceIndicator() }
