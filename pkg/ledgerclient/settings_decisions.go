package ledgerclient

import (
	"context"
	"time"
)

// Decision providers and tasks (task S8, ADR-0066 point 8): keyed settings
// objects served like the settings groups. Each always exists, so it is read,
// patched with the version read (a never-written object is version 1) and
// reset. They need integrations:read to read and integrations:write to
// write; every write is a sensitive write, so an API token must be the root
// token of the root account (403 root_token_required otherwise) and MCP is
// never available. A provider's api_key is write-only: send it in a patch to
// set it (nil clears it), read api_key_set, api_key_source and api_key_state
// from the group's Values; the key is never returned.

// DecisionObjectSummary is one entry of [Client.ListDecisionProviders] or
// [Client.ListDecisionTasks].
type DecisionObjectSummary struct {
	Name       string             `json:"name"`
	Version    int64              `json:"version"`
	UpdatedAt  *time.Time         `json:"updated_at"`
	Pinned     bool               `json:"pinned"`
	ApplyState SettingsApplyState `json:"apply_state"`
}

func (c *Client) listDecisionObjects(ctx context.Context, op operation) ([]DecisionObjectSummary, error) {
	var p Page[DecisionObjectSummary]
	if err := c.do(ctx, request{op: op}, &p); err != nil {
		return nil, err
	}
	return p.Items, nil
}

func (c *Client) getDecisionObject(ctx context.Context, op operation, param, name string) (*SettingsGroup, error) {
	var out SettingsGroup
	if err := c.do(ctx, request{op: op, params: map[string]string{param: name}}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) updateDecisionObject(ctx context.Context, op operation, param, name string, version int64, patch MergePatch) (*SettingsGroup, error) {
	var out SettingsGroup
	if err := c.do(ctx, request{op: op, params: map[string]string{param: name}, version: version, body: patch}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) resetDecisionObject(ctx context.Context, op operation, param, name string, version int64) (*SettingsGroup, error) {
	var out SettingsGroup
	if err := c.do(ctx, request{op: op, params: map[string]string{param: name}, version: version}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ListDecisionProviders returns the decision providers (needs integrations:read).
func (c *Client) ListDecisionProviders(ctx context.Context) ([]DecisionObjectSummary, error) {
	return c.listDecisionObjects(ctx, opListDecisionProviders)
}

// GetDecisionProvider returns one provider's effective settings (openrouter,
// openai, anthropic or typesafe).
func (c *Client) GetDecisionProvider(ctx context.Context, provider string) (*SettingsGroup, error) {
	return c.getDecisionObject(ctx, opGetDecisionProvider, "provider", provider)
}

// UpdateDecisionProvider applies a merge patch to a provider whose current
// version is version (If-Match). Needs integrations:write and the root token.
func (c *Client) UpdateDecisionProvider(ctx context.Context, provider string, version int64, patch MergePatch) (*SettingsGroup, error) {
	return c.updateDecisionObject(ctx, opUpdateDecisionProvider, "provider", provider, version, patch)
}

// ResetDecisionProvider removes the provider's stored settings and key that no
// configuration layer pins.
func (c *Client) ResetDecisionProvider(ctx context.Context, provider string, version int64) (*SettingsGroup, error) {
	return c.resetDecisionObject(ctx, opResetDecisionProvider, "provider", provider, version)
}

// ListDecisionTasks returns the decision tasks (needs integrations:read).
func (c *Client) ListDecisionTasks(ctx context.Context) ([]DecisionObjectSummary, error) {
	return c.listDecisionObjects(ctx, opListDecisionTasks)
}

// GetDecisionTask returns one task's effective settings (categorisation,
// label_suggestion, alerts or payment_matching).
func (c *Client) GetDecisionTask(ctx context.Context, task string) (*SettingsGroup, error) {
	return c.getDecisionObject(ctx, opGetDecisionTask, "task", task)
}

// UpdateDecisionTask applies a merge patch to a task whose current version is
// version (If-Match). The ADR-0060 rules apply (400 validation_failed).
func (c *Client) UpdateDecisionTask(ctx context.Context, task string, version int64, patch MergePatch) (*SettingsGroup, error) {
	return c.updateDecisionObject(ctx, opUpdateDecisionTask, "task", task, version, patch)
}

// ResetDecisionTask removes the task's stored settings that no configuration
// layer pins.
func (c *Client) ResetDecisionTask(ctx context.Context, task string, version int64) (*SettingsGroup, error) {
	return c.resetDecisionObject(ctx, opResetDecisionTask, "task", task, version)
}
