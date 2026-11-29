package decisions_test

import (
	"context"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions/decisionstest"
)

func floorEnv(t *testing.T, mod func(*decisions.TaskConfig), replies ...decisionstest.Reply) (*decisions.Service, *env) {
	t.Helper()
	e := newEnv()
	e.consents.Grant("openai", decisions.TaskCategorisation)
	e.consents.Grant("anthropic", decisions.TaskCategorisation)
	tc := taskCfg("openai", "m")
	tc.AutoApply = true
	if mod != nil {
		mod(&tc)
	}
	p := decisionstest.NewProvider("openai", replies...)
	return e.service(t, one(decisions.TaskCategorisation, tc), p, decisionstest.NewProvider("anthropic", decisionstest.Reply{Output: `{"choice":"c1","confidence":0.8999}`})), e
}

func TestAutoApplyFloorBoundary(t *testing.T) {
	for _, tt := range []struct {
		conf    string
		floor   string // empty: the default 0.90
		apply   bool
		blocked bool
	}{
		{"0.8999", "", false, true},
		{"0.90", "", true, false},
		{"0.9", "", true, false},
		{"0.9001", "", true, false},
		{"1.0", "", true, false},
		{"0.8999", "0.8999", true, false},
		{"0.89", "0.8999", false, true},
		{"0.000001", "0.000001", true, false},
		{"1", "1", true, false},
		{"0.999999", "1", false, true},
	} {
		t.Run(tt.conf+"/"+tt.floor, func(t *testing.T) {
			s, _ := floorEnv(t, func(c *decisions.TaskConfig) { c.AutoApplyMinConfidence = tt.floor },
				decisionstest.Reply{Output: `{"choice":"c2","confidence":` + tt.conf + `}`})
			res, err := s.Run(context.Background(), decisions.TaskCategorisation, input())
			if err != nil || res.Suggestion == nil {
				t.Fatalf("%+v %v", res, err)
			}
			sg := res.Suggestion
			wantFloor := tt.floor
			if wantFloor == "" {
				wantFloor = "0.90"
			}
			if sg.AutoApply != tt.apply || sg.AutoApplyBlocked != tt.blocked || sg.AutoApplyFloor != wantFloor || sg.State != decisions.StatePending {
				t.Fatalf("%+v", sg)
			}
		})
	}
}

func TestAutoApplyFloorNullChoiceIsNeverApplied(t *testing.T) {
	s, _ := floorEnv(t, func(c *decisions.TaskConfig) { c.AutoApplyMinConfidence = "0.5" },
		decisionstest.Reply{Output: `{"choice":null,"confidence":1.0}`})
	res, err := s.Run(context.Background(), decisions.TaskCategorisation, input())
	if err != nil || res.Suggestion == nil {
		t.Fatalf("%+v %v", res, err)
	}
	// Auto-apply was on, so the floor is recorded; a null choice is not "blocked by the floor".
	if sg := res.Suggestion; sg.AutoApply || sg.AutoApplyBlocked || sg.AutoApplyFloor != "0.5" || sg.Decision.Choice != nil {
		t.Fatalf("%+v", sg)
	}
}

func TestAutoApplyFloorAppliesToAFallbackAnswer(t *testing.T) {
	// The primary has an outage; the fallback answers with 0.8999, below the floor.
	s, _ := floorEnv(t, func(c *decisions.TaskConfig) {
		c.Fallback = []decisions.Route{{Provider: "anthropic", Model: "m"}}
	}, decisionstest.Reply{Err: &decisions.ProviderError{Kind: decisions.KindUnavailable}})
	res, err := s.Run(context.Background(), decisions.TaskCategorisation, input())
	if err != nil || res.Suggestion == nil || res.Provider != "anthropic" {
		t.Fatalf("%+v %v", res, err)
	}
	if sg := res.Suggestion; sg.AutoApply || !sg.AutoApplyBlocked || sg.AutoApplyFloor != "0.90" || sg.Provider != "anthropic" {
		t.Fatalf("%+v", sg)
	}
}

func TestAutoApplyFloorIsNotRecordedWhenAutoApplyIsOff(t *testing.T) {
	s, _ := floorEnv(t, func(c *decisions.TaskConfig) { c.AutoApply = false },
		decisionstest.Reply{Output: `{"choice":"c2","confidence":0.99}`})
	res, err := s.Run(context.Background(), decisions.TaskCategorisation, input())
	if err != nil || res.Suggestion == nil {
		t.Fatalf("%+v %v", res, err)
	}
	if sg := res.Suggestion; sg.AutoApply || sg.AutoApplyBlocked || sg.AutoApplyFloor != "" {
		t.Fatalf("%+v", sg)
	}
}

func TestParseFloor(t *testing.T) {
	for _, ok := range []string{"0.90", "0.9", "1", "1.0", "1.000000", "0.000001", "0.8999"} {
		if _, err := decisions.ParseFloor(ok); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "0", "0.0", "0.000000", "1.1", "1.000001", "2", "-0.5", ".9", "0.9.1", "9e-1", "NaN", "0.9999999", " 0.9", "0,9", "abc"} {
		if _, err := decisions.ParseFloor(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if decisions.EffectiveFloor("") != decisions.DefaultAutoApplyFloor || decisions.DefaultAutoApplyFloor != "0.90" {
		t.Error("default floor")
	}
}

func TestConfigRejectsAnInvalidFloor(t *testing.T) {
	all := []decisions.Provider{decisionstest.NewProvider("openai")}
	for _, bad := range []string{"0", "1.5", "abc", "-1", "0.1234567"} {
		tc := taskCfg("openai", "m")
		tc.AutoApply = true
		tc.AutoApplyMinConfidence = bad
		_, err := decisions.New(decisions.Config{Tasks: map[decisions.TaskName]decisions.TaskConfig{decisions.TaskCategorisation: tc}}, all, depsOnly(newEnv()))
		if err == nil || !strings.Contains(err.Error(), "auto-apply minimum confidence") {
			t.Errorf("%q: %v", bad, err)
		}
	}
}
