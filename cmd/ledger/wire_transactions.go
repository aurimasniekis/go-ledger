package main

import (
	"io/fs"
	"net/http"

	"github.com/aurimasniekis/go-ledger/internal/web"
)

// uiHandler serves the embedded UI. The page may fetch icons (ADR-0121).
func uiHandler(ui fs.FS) http.Handler {
	return web.Handler(ui, web.WithIcons(func() bool { return true }))
}
