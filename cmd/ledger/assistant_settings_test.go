package main

import (
	"strings"
	"testing"
)

// The assistant's key is a write-only secret; the token of a Claude account
// and the program's path are deployment settings that the API shows as set or
// unset and never takes.
func TestAssistantCredentialsNeverLeaveTheSettings(t *testing.T) {
	const token, path = settingsSecret + "-token", "/opt/program-of-the-assistant"
	f := newAPIFixtureEnv(t, calendarUTC(), map[string]string{"LEDGER_ASSISTANT_OAUTH_TOKEN": token, "LEDGER_ASSISTANT_PROGRAM_PATH": path})

	_, _, raw := f.settingsCall("GET", "/api/v1/settings/deployment", "", "", f.admin())
	for _, want := range []string{`{"key":"assistant.oauth_token","source":"environment","set":true}`, `{"key":"assistant.program_path","source":"environment","set":true}`, `{"key":"assistant.api_key_file","source":"default","set":false}`} {
		if !strings.Contains(raw, want) {
			t.Errorf("deployment lacks %s", want)
		}
	}
	code, g, all := f.settingsCall("PATCH", "/api/v1/settings/assistant", `{"api_key":"`+settingsSecret+`","limits.session_cost":"0.25"}`, "1", f.rootHdr())
	if code != 200 || g["api_key_set"] != true || g["api_key_source"] != "api" || g["limits.session_cost"] != "0.25" {
		t.Errorf("PATCH: %d %s", code, all)
	}
	raw += all
	for body, want := range map[string]int{
		`{"oauth_token":"` + token + `"}`:  400,
		`{"program_path":"/bin/sh"}`:       400,
		`{"limits.monthly_cost":"a lot"}`:  400,
		`{"limits.batch":21}`:              400,
		`{"api_key":"` + token + `\nX=1"}`: 400,
	} {
		code, _, all := f.settingsCall("PATCH", "/api/v1/settings/assistant", body, "2", f.rootHdr())
		if code != want {
			t.Errorf("a refused write is %d, want %d", code, want)
		}
		raw += all
	}
	_, _, all = f.settingsCall("GET", "/api/v1/settings/assistant", "", "", f.admin())
	if raw += all; strings.Contains(raw, settingsSecret) || strings.Contains(raw, path) {
		t.Error("an answer holds a credential or the path")
	}
}
