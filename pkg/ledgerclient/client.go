package ledgerclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// APIPath is the base path of version 1 of the API.
const APIPath = "/api/v1"

const maxResponseBytes = 8 << 20

// Client calls the Management API with a bearer token. It is safe for
// concurrent use.
type Client struct {
	base  string // scheme://host[:port], no trailing slash
	token string
	hc    *http.Client
	slow  *http.Client // hc with a timeout above the server's refresh bound
	ua    string
}

// Option configures New.
type Option func(*settings)

type settings struct {
	hc       *http.Client
	insecure bool
	timeout  time.Duration
	refresh  time.Duration
	ua       string
}

// WithHTTPClient replaces the HTTP client (for example to set a transport or
// a CA pool). Its redirect policy is replaced: the client never follows
// redirects, so the token cannot be sent anywhere unintended. If its Timeout is
// zero, the WithTimeout value is applied to it; a non-zero Timeout is kept.
func WithHTTPClient(hc *http.Client) Option { return func(s *settings) { s.hc = hc } }

// WithTimeout sets the per-request timeout (default 30 seconds) of the default
// HTTP client, and of a WithHTTPClient client whose Timeout is zero.
func WithTimeout(d time.Duration) Option { return func(s *settings) { s.timeout = d } }

// DefaultRefreshTimeout is the default per-request timeout of a bank refresh.
// The server waits for a refresh up to its write timeout minus 5 seconds (55
// seconds by default), so the client must wait longer than that or a slow
// refresh would be reported as a client timeout instead of refresh_running.
const DefaultRefreshTimeout = 90 * time.Second

// WithRefreshTimeout sets the per-request timeout of RefreshBankConnection and
// PurgeBankConnection (and of a Raw call to their paths). The effective value is
// never below the ordinary timeout. Set it above the server's write_timeout
// when that was raised. Default [DefaultRefreshTimeout].
func WithRefreshTimeout(d time.Duration) Option { return func(s *settings) { s.refresh = d } }

// WithInsecureHTTP allows a plain http:// URL to a host that is not a
// loopback address. Without it New refuses, because the token would cross the
// network unencrypted.
func WithInsecureHTTP() Option { return func(s *settings) { s.insecure = true } }

// WithUserAgent sets the User-Agent header.
func WithUserAgent(ua string) Option { return func(s *settings) { s.ua = ua } }

// New returns a client for the Ledger instance at baseURL (for example
// "https://ledger.example.com" or "http://127.0.0.1:8080"; a trailing
// "/api/v1" is accepted). token is an API token sent as "Authorization:
// Bearer"; it is never included in an error or log line by this package.
func New(baseURL, token string, opts ...Option) (*Client, error) {
	s := settings{timeout: 30 * time.Second, refresh: DefaultRefreshTimeout, ua: "ledgerclient"}
	for _, o := range opts {
		o(&s)
	}
	if strings.TrimSpace(token) == "" {
		return nil, errors.New("ledgerclient: no token")
	}
	if strings.ContainsAny(token, "\r\n ") {
		return nil, errors.New("ledgerclient: the token contains whitespace")
	}
	u, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, errors.New("ledgerclient: the URL must be http:// or https:// with a host")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("ledgerclient: the URL must not hold credentials, a query or a fragment")
	}
	path := strings.TrimSuffix(strings.TrimSuffix(u.Path, "/"), APIPath)
	if path != "" {
		return nil, errors.New("ledgerclient: the URL must not have a path other than " + APIPath)
	}
	if u.Scheme == "http" && !s.insecure && !isLoopback(u.Hostname()) {
		return nil, errors.New("ledgerclient: refusing to send a token over plain http to a non-loopback host; use https")
	}
	hc := s.hc
	if hc == nil {
		hc = &http.Client{Timeout: s.timeout}
	} else {
		cp := *hc
		if cp.Timeout == 0 {
			cp.Timeout = s.timeout
		}
		hc = &cp
	}
	hc.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	slow := *hc
	slow.Timeout = max(hc.Timeout, s.refresh)
	return &Client{base: u.Scheme + "://" + u.Host, token: token, hc: hc, slow: &slow, ua: s.ua}, nil
}

// httpFor picks the HTTP client for a call: a refresh waits longer, and so does a purge, which writes a backup first. Only
// POST /bank-connections/{id}/refresh and /purge qualify; a GET of such a path, or any other path, keeps the ordinary timeout.
func (c *Client) httpFor(method, path string) *http.Client {
	if strings.EqualFold(method, http.MethodPost) && isSlowBankPath(path) {
		return c.slow
	}
	return c.hc
}

// isSlowBankPath reports whether path is /bank-connections/{id}/refresh or /purge with a non-empty id, segment by segment.
func isSlowBankPath(path string) bool {
	seg := strings.Split(path, "/")
	return len(seg) == 4 && seg[0] == "" && seg[1] == "bank-connections" && seg[2] != "" && (seg[3] == "refresh" || seg[3] == "purge")
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// request describes one call of an operation.
type request struct {
	op      operation
	pathID  string
	pathID2 string // the second path parameter, {payment_id} or {adjustment_id}
	query   url.Values
	body    any
	version int64 // If-Match when > 0
	// params fills any other {placeholder} of the path (object_type, object_id,
	// label_id), each escaped.
	params map[string]string
}

// do performs req and decodes a 2xx JSON answer into out (nil: ignore it).
func (c *Client) do(ctx context.Context, req request, out any) error {
	path := req.op.Path
	if req.pathID != "" {
		// A path has one first parameter: {id}, or {application} for the
		// institutions of a bank application.
		path = strings.Replace(path, "{id}", url.PathEscape(req.pathID), 1)
		path = strings.Replace(path, "{application}", url.PathEscape(req.pathID), 1)
	}
	if req.pathID2 != "" {
		path = strings.Replace(path, "{payment_id}", url.PathEscape(req.pathID2), 1)
		path = strings.Replace(path, "{adjustment_id}", url.PathEscape(req.pathID2), 1)
	}
	for k, v := range req.params {
		path = strings.Replace(path, "{"+k+"}", url.PathEscape(v), 1)
	}
	u := c.base + APIPath + path
	if len(req.query) > 0 {
		u += "?" + req.query.Encode()
	}
	var body io.Reader
	if req.body != nil {
		b, err := json.Marshal(req.body)
		if err != nil {
			return fmt.Errorf("ledgerclient: encode request: %w", err)
		}
		body = bytes.NewReader(b)
	}
	hr, err := http.NewRequestWithContext(ctx, req.op.Method, u, body)
	if err != nil {
		return fmt.Errorf("ledgerclient: build request: %w", err)
	}
	hr.Header.Set("Authorization", "Bearer "+c.token)
	hr.Header.Set("Accept", "application/json")
	hr.Header.Set("User-Agent", c.ua)
	if req.body != nil {
		ct := "application/json"
		if req.op.Method == http.MethodPatch {
			ct = "application/merge-patch+json"
		}
		hr.Header.Set("Content-Type", ct)
	}
	if req.version > 0 {
		hr.Header.Set("If-Match", strconv.Quote(strconv.FormatInt(req.version, 10)))
	}
	resp, err := c.httpFor(req.op.Method, path).Do(hr)
	if err != nil {
		// net/http errors name the URL, never the headers.
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return fmt.Errorf("ledgerclient: %s %s: %w", req.op.Method, APIPath+path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return fmt.Errorf("ledgerclient: read response: %w", err)
	}
	if len(data) > maxResponseBytes {
		return errors.New("ledgerclient: response is too large")
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		e := decodeError(resp.StatusCode, data)
		e.RetryAfter = retryAfter(resp.Header)
		return e
	}
	if out == nil || resp.StatusCode == http.StatusNoContent {
		return nil
	}
	if raw, ok := out.(*[]byte); ok { // a picture
		*raw = data
		return nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("ledgerclient: decode response: %w", err)
	}
	return nil
}

// RawResponse is an answer of [Client.Raw].
type RawResponse struct {
	Status int
	Body   []byte
	// Location is the Location header of the answer (the created resource).
	Location string
	// RetryAfter is the Retry-After header of the answer; 0 when absent.
	RetryAfter time.Duration
	// Truncated reports that the body was larger than the client keeps and
	// is empty. The call itself completed and Status is the server's real
	// status: a caller must not treat it as a failed call, because a write has
	// already happened.
	Truncated bool
}

// Raw performs one call of the API and returns the answer whatever its
// status, for callers (the MCP stdio mode) that relay answers unchanged. path
// is relative to /api/v1 and starts with "/"; query and ifMatch (an entity tag
// such as "3", or empty) are optional. A body is sent as JSON, or as a merge
// patch for PATCH. Transport problems are errors; a 4xx or 5xx answer is not.
// The token is never part of an error.
func (c *Client) Raw(ctx context.Context, method, path string, query url.Values, body []byte, ifMatch string) (*RawResponse, error) {
	return c.RawHeader(ctx, method, path, query, body, ifMatch, nil)
}

// RawHeader is [Client.Raw] with extra request headers (never Authorization).
func (c *Client) RawHeader(ctx context.Context, method, path string, query url.Values, body []byte, ifMatch string, extra http.Header) (*RawResponse, error) {
	if !strings.HasPrefix(path, "/") || strings.ContainsAny(path, "?#") {
		return nil, errors.New("ledgerclient: path must start with / and hold no query")
	}
	u := c.base + APIPath + path
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	hr, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return nil, fmt.Errorf("ledgerclient: build request: %w", err)
	}
	hr.Header.Set("Authorization", "Bearer "+c.token)
	hr.Header.Set("Accept", "application/json")
	hr.Header.Set("User-Agent", c.ua)
	if body != nil {
		ct := "application/json"
		if method == http.MethodPatch {
			ct = "application/merge-patch+json"
		}
		hr.Header.Set("Content-Type", ct)
	}
	if ifMatch != "" {
		hr.Header.Set("If-Match", ifMatch)
	}
	for k, v := range extra {
		if !strings.EqualFold(k, "Authorization") {
			hr.Header[http.CanonicalHeaderKey(k)] = append([]string(nil), v...)
		}
	}
	resp, err := c.httpFor(method, path).Do(hr)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return nil, fmt.Errorf("ledgerclient: %s %s: %w", method, APIPath+path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return nil, fmt.Errorf("ledgerclient: read response: %w", err)
	}
	out := &RawResponse{Status: resp.StatusCode, Location: resp.Header.Get("Location"), RetryAfter: retryAfter(resp.Header)}
	if len(data) > maxResponseBytes {
		out.Truncated = true
		return out, nil
	}
	out.Body = data
	return out, nil
}

// retryAfter reads Retry-After given in whole seconds (the API sends no
// date); 0 when absent or not a positive number.
func retryAfter(h http.Header) time.Duration {
	n, err := strconv.Atoi(strings.TrimSpace(h.Get("Retry-After")))
	if err != nil || n <= 0 || n > 7*24*3600 {
		return 0
	}
	return time.Duration(n) * time.Second
}

func decodeError(status int, data []byte) *APIError {
	e := &APIError{Status: status}
	if json.Unmarshal(data, e) != nil || e.Code == "" {
		// Not the API's envelope (a proxy, a crashed server): keep the status.
		*e = APIError{Status: status, Message: http.StatusText(status)}
	}
	return e
}
