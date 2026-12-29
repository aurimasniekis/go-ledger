// Package logos gets a company's logo from logo.dev once and keeps it in Ledger
// (ADR-0121). Only the merchant's website name and the operator's key leave the
// machine; the browser gets the picture from Ledger and never meets logo.dev.
package logos

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg" // logo.dev is asked for PNG; a JPEG is accepted too
	"image/png"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Source is the source token of a logo from logo.dev, and Attribution the text
// shown for it.
const (
	Source      = "logo.dev"
	Attribution = "Logos provided by Logo.dev"
)

const (
	apiURL = "https://api.logo.dev"
	// maxDownload bounds both answers as read; maxSide the picture's width and
	// height before it is decoded; maxStored the PNG that is kept.
	maxDownload = 1 << 20
	maxSide     = 1024
	maxStored   = 256 << 10
	// size is the picture asked for: four times the largest tile.
	size = "160"
)

// Errors of a lookup. None carries the key, an address or an answer's text.
var (
	// ErrNone: logo.dev has no logo for the website.
	ErrNone = errors.New("logos: no logo for this website")
	// ErrLater: logo.dev is still preparing it, or asks to slow down.
	ErrLater = errors.New("logos: not ready yet")
	// ErrOutOfCredits: the account's credits for this month are used up.
	ErrOutOfCredits = errors.New("logos: the logo.dev account is out of credits")
	// ErrKeyRefused: the key is wrong, disabled or not a secret key.
	ErrKeyRefused = errors.New("logos: logo.dev refused the key")
	// ErrUnusable: what came back is not a picture Ledger accepts.
	ErrUnusable = errors.New("logos: the answer is not a usable picture")
	// ErrUnchanged: the picture is the one that is stored already.
	ErrUnchanged = errors.New("logos: the picture has not changed")
)

// Picture is a logo as Ledger keeps it: a PNG it encoded itself.
type Picture struct {
	PNG  []byte
	ETag string // logo.dev's version of the picture
}

// Fetcher looks a logo up.
type Fetcher interface {
	// Fetch returns the logo of a website. etag is the version stored already,
	// or empty; [ErrUnchanged] says that it is still the current one.
	Fetch(ctx context.Context, domain, etag string) (Picture, error)
}

// Client asks logo.dev.
type Client struct {
	key    string
	base   string
	http   *http.Client
	allows func(*url.URL) bool // where a picture may be downloaded from
}

// NewClient returns a client for the operator's secret key.
func NewClient(key string) *Client {
	return &Client{key: key, base: apiURL, allows: underLogoDev, http: &http.Client{Timeout: 15 * time.Second,
		// Never follow a redirect: it would lead away from the checked host.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

// underLogoDev accepts https addresses of logo.dev and hosts below it.
func underLogoDev(u *url.URL) bool {
	h := strings.ToLower(u.Hostname())
	return u.Scheme == "https" && u.User == nil && (u.Port() == "" || u.Port() == "443") && (h == "logo.dev" || strings.HasSuffix(h, ".logo.dev"))
}

func (c *Client) get(ctx context.Context, address, key string) (*http.Response, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, nil, errors.New("logos: the request could not be built")
	}
	req.Header.Set("User-Agent", "ledger-logos")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		// err quotes the address, which is a temporary secret for a download.
		return nil, nil, errors.New("logos: logo.dev did not answer")
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxDownload+1))
	if err != nil {
		return nil, nil, errors.New("logos: the answer could not be read")
	}
	if len(body) > maxDownload {
		return nil, nil, ErrUnusable
	}
	return resp, body, nil
}

// Fetch implements [Fetcher].
func (c *Client) Fetch(ctx context.Context, domain, etag string) (Picture, error) {
	resp, body, err := c.get(ctx, c.base+"/v2/brands/logo?domain="+url.QueryEscape(domain), c.key)
	if err != nil {
		return Picture{}, err
	}
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusAccepted, http.StatusTooManyRequests:
		return Picture{}, ErrLater
	case http.StatusNotFound:
		return Picture{}, ErrNone
	case http.StatusPaymentRequired:
		return Picture{}, ErrOutOfCredits
	case http.StatusUnauthorized, http.StatusForbidden:
		return Picture{}, ErrKeyRefused
	default:
		return Picture{}, fmt.Errorf("logos: logo.dev answered HTTP %d", resp.StatusCode)
	}
	var answer struct {
		Data struct {
			URL  string `json:"url"`
			ETag string `json:"etag"`
		} `json:"data"`
	}
	if json.Unmarshal(body, &answer) != nil {
		return Picture{}, ErrUnusable
	}
	version := answer.Data.ETag
	if len(version) > 200 {
		version = ""
	}
	if etag != "" && version == etag {
		return Picture{}, ErrUnchanged
	}
	u, err := url.Parse(answer.Data.URL)
	if err != nil || !c.allows(u) {
		return Picture{}, ErrUnusable
	}
	q := u.Query()
	q.Set("format", "png")
	q.Set("size", size)
	u.RawQuery = q.Encode()
	// The download address is enough by itself: the key is not sent there.
	resp, body, err = c.get(ctx, u.String(), "")
	if err != nil {
		return Picture{}, err
	}
	if resp.StatusCode != http.StatusOK {
		return Picture{}, fmt.Errorf("logos: the picture answered HTTP %d", resp.StatusCode)
	}
	if t, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type")); err != nil || (t != "image/png" && t != "image/jpeg") {
		return Picture{}, ErrUnusable
	}
	data, err := reencode(body)
	return Picture{PNG: data, ETag: version}, err
}

// reencode decodes a picture and writes it as a PNG of Ledger's own, so that
// nothing but pixels is ever kept or served.
func reencode(data []byte) ([]byte, error) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > maxSide || cfg.Height > maxSide {
		return nil, ErrUnusable
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, ErrUnusable
	}
	var out bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.BestCompression}).Encode(&out, img); err != nil || out.Len() > maxStored {
		return nil, ErrUnusable
	}
	return out.Bytes(), nil
}
