package main

import (
	"context"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
)

// alertKinds reports each kind for GET /alert-kinds.
type alertKinds struct {
	run  *alertRunner
	pass *passTimes
}

func (a alertKinds) AlertKinds(context.Context) []httpapi.AlertKindState {
	set := alertSettings(*a.run.config.Load())
	next, _ := a.pass.next()
	out := []httpapi.AlertKindState{}
	for _, i := range alerts.Infos() {
		out = append(out, httpapi.AlertKindState{Info: i, Setting: set[i.Kind], Available: a.run.det.Available(i.Kind),
			LastChecked: a.run.det.LastChecked(i.Kind), NextCheck: next})
	}
	return out
}
