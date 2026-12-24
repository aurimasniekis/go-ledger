package citrial

import "testing"

func TestDeliberateFailure(t *testing.T) { t.Fatal("deliberate failure: CI trial, never merge") }
