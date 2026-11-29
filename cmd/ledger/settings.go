package main

import (
	"context"
	"log/slog"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/logging"
	"github.com/aurimasniekis/go-ledger/internal/mcpserver"
	"github.com/aurimasniekis/go-ledger/internal/settings"
)

func mcpSettings(c config.MCP) mcpserver.Settings {
	return mcpserver.Settings{Enabled: c.Enabled, RequestsPerMinute: c.RequestsPerMinute, Burst: c.Burst, MaxRequestBytes: c.MaxRequestBytes}
}

// bindMCP makes the mcp group live (ADR-0066 point 16): a write to mcp.enabled
// switches the endpoint, and the rate, burst and request size apply from the
// next request. The returned function removes the subscription.
func bindMCP(svc *settings.Service, e *mcpserver.Endpoint, log *slog.Logger) (cancel func()) {
	return svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		c := snap.Config().MCP
		e.Configure(mcpSettings(c))
		log.Info("MCP settings applied", "enabled", c.Enabled, "requests_per_minute", c.RequestsPerMinute, "burst", c.Burst, "max_request_bytes", c.MaxRequestBytes)
		return nil
	}, "mcp")
}

// bindLogging makes the logging group live (ADR-0066 point 16): a write to
// log.level through the settings API changes the level of the running logger
// without a restart. It is the first consumer of the settings service's
// subscriptions. log.format stays a deployment setting. The change itself is
// on record in the audit log (settings.updated), not in the log. The returned
// function removes the subscription.
func bindLogging(svc *settings.Service, level *slog.LevelVar) (cancel func()) {
	return svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		lv, err := logging.ParseLevel(snap.Config().Log.Level)
		if err != nil {
			return err
		}
		level.Set(lv)
		return nil
	}, "logging")
}
