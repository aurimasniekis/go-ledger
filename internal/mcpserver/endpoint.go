package mcpserver

import (
	"net/http"
	"sync/atomic"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/aurimasniekis/go-ledger/internal/httpapi"
)

// Settings are the runtime settings of the MCP endpoint (the mcp group of
// ADR-0066): the switch, the per-token rate and the request size limit.
type Settings struct {
	Enabled           bool
	RequestsPerMinute int
	Burst             int
	MaxRequestBytes   int64
}

// Endpoint is the MCP endpoint of a running server. It follows the mcp
// settings without a restart (ADR-0066 point 16): [Endpoint.Configure] turns
// the endpoint on or off and changes its limits for the next request, while a
// request in flight finishes with the handler it started with. A token's
// remaining burst survives a change of rate: the buckets are kept.
type Endpoint struct {
	srv     *mcp.Server
	limiter *Limiter
	cur     atomic.Pointer[http.Handler] // nil handler: switched off
}

// NewEndpoint returns an endpoint serving srv with the given settings. now
// is the limiter's clock (nil: time.Now).
func NewEndpoint(srv *mcp.Server, s Settings, now func() time.Time) *Endpoint {
	e := &Endpoint{srv: srv, limiter: NewLimiter(s.RequestsPerMinute, s.Burst, now)}
	e.Configure(s)
	return e
}

// Configure applies new settings.
func (e *Endpoint) Configure(s Settings) {
	if !s.Enabled {
		e.cur.Store(nil)
		return
	}
	e.limiter.SetLimits(s.RequestsPerMinute, s.Burst)
	h := Handler(e.srv, HandlerOptions{Limiter: e.limiter, MaxRequestBytes: s.MaxRequestBytes})
	e.cur.Store(&h)
}

// Enabled reports whether the endpoint currently answers.
func (e *Endpoint) Enabled() bool { return e.cur.Load() != nil }

// ServeHTTP serves one request, or answers 404 while the endpoint is off.
func (e *Endpoint) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := e.cur.Load()
	if h == nil {
		httpapi.WriteError(w, r, httpapi.NotFound("the MCP endpoint is turned off (mcp.enabled is false)"))
		return
	}
	(*h).ServeHTTP(w, r)
}
