package assistant

import (
	"os"
	"strings"
)

// proxyNames are the only variables that reach the program with the value they
// have in Ledger's own environment.
var proxyNames = []string{"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"}

// programPath is the PATH of the program. It has no tool that runs another
// program, so it needs none of Ledger's own.
const programPath = "/usr/bin:/bin"

// CredentialKind says what a credential is.
type CredentialKind string

// Credential kinds (ADR-0122, point 15).
const (
	CredentialAPIKey     CredentialKind = "api_key"
	CredentialOAuthToken CredentialKind = "oauth_token"
)

// Credential is the one secret that is passed to the program. It prints as
// nothing, so it cannot end up in a log by accident.
type Credential struct {
	Kind   CredentialKind
	Secret string
}

// String hides the secret.
func (c Credential) String() string { return string(c.Kind) }

// GoString hides the secret from %#v.
func (c Credential) GoString() string { return "assistant.Credential(" + string(c.Kind) + ")" }

func (c Credential) usable() bool {
	return (c.Kind == CredentialAPIKey || c.Kind == CredentialOAuthToken) &&
		c.Secret != "" && !strings.ContainsAny(c.Secret, "\x00\r\n")
}

func (c Credential) envName() string {
	if c.Kind == CredentialOAuthToken {
		return "CLAUDE_CODE_OAUTH_TOKEN"
	}
	return "ANTHROPIC_API_KEY"
}

// dirs are the directories of one session. All are new and empty.
type dirs struct {
	home, config, work, tmp string
}

type envVar struct{ name, value string }

// environment returns the whole environment of the program: the names to take
// out of the inherited one, and the variables to set. Everything inherited is
// taken out, because Ledger's own environment holds secrets (ADR-0122, point 8).
func environment(inherited []string, d dirs, c Credential) (unset []string, set []envVar) {
	set = []envVar{
		{"HOME", d.home},
		{"PATH", programPath},
		{"TMPDIR", d.tmp},
		{"CLAUDE_CONFIG_DIR", d.config},
		{c.envName(), c.Secret},
		{"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"},
		{"CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1"},
		// The version is pinned by its checksum; go-x sets this too.
		{"DISABLE_AUTOUPDATER", "1"},
	}
	for _, kv := range inherited {
		name, value, _ := strings.Cut(kv, "=")
		if name == "" {
			continue
		}
		unset = append(unset, name)
		for _, p := range proxyNames {
			if name == p && value != "" {
				set = append(set, envVar{name, value})
			}
		}
	}
	return unset, set
}

// portable reports whether a name can be taken out of the inherited
// environment by go-x/hostexec, which refuses others.
func portable(name string) bool {
	if name == "" || strings.HasPrefix(name, "_hx_") {
		return false
	}
	for i, r := range name {
		ok := r == '_' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || i > 0 && r >= '0' && r <= '9'
		if !ok {
			return false
		}
	}
	return true
}

// dropUnportable removes the variables with other names from Ledger's own
// environment, such as the functions a shell exports ("BASH_FUNC_which%%").
// No setting of Ledger has such a name, and a session would refuse to start
// while one is there, because it could not be kept from the program.
func dropUnportable() {
	for _, kv := range os.Environ() {
		if name, _, _ := strings.Cut(kv, "="); name != "" && !portable(name) {
			_ = os.Unsetenv(name)
		}
	}
}
