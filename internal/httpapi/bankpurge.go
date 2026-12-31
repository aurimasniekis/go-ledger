package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// Deleting a disconnected bank connection and its stored data (ADR-0111): a
// preview, and a purge that repeats the preview's confirmation. Counts only:
// no account, description or amount is in either answer.

type bankPurgeDeletedJSON struct {
	Accounts            int `json:"accounts"`
	Balances            int `json:"balances"`
	Transactions        int `json:"transactions"`
	RefreshRuns         int `json:"refresh_runs"`
	MerchantEnrichments int `json:"merchant_enrichments"`
	DerivedAssignments  int `json:"derived_assignments"`
	DerivedMatches      int `json:"derived_matches"`
	DerivedDetails      int `json:"derived_details"`
}

type bankPurgeRemovedJSON struct {
	MerchantDecisions  int `json:"merchant_decisions"`
	Assignments        int `json:"assignments"`
	BucketMembers      int `json:"bucket_members"`
	TransferMarks      int `json:"transfer_marks"`
	AccountPurposes    int `json:"account_purposes"`
	TransactionDetails int `json:"transaction_details"`
	IncomeLinks        int `json:"income_links"`
}

type bankPurgeKeptJSON struct {
	PaidEvidence            int `json:"paid_evidence"`
	WithinTolerance         int `json:"within_tolerance"`
	ReplacingManualPayments int `json:"replacing_manual_payments"`
	OtherHistory            int `json:"other_history"`
	ClosedSuggestions       int `json:"closed_suggestions"`
	Occurrences             int `json:"occurrences"`
}

type bankPurgeChangedJSON struct {
	SuggestionsSuperseded int `json:"suggestions_superseded"`
	AlertsResolved        int `json:"alerts_resolved"`
	IncomeArrivals        int `json:"income_arrivals"`
	IncomesWithoutAccount int `json:"incomes_without_account"`
}

// bankPurgeCountsJSON is what a purge deletes, removes, keeps and changes.
type bankPurgeCountsJSON struct {
	Deleted          bankPurgeDeletedJSON `json:"deleted"`
	RemovedDecisions bankPurgeRemovedJSON `json:"removed_decisions"`
	KeptMatches      bankPurgeKeptJSON    `json:"kept_matches"`
	Changed          bankPurgeChangedJSON `json:"changed"`
}

type bankPurgeInstitutionJSON struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Country string `json:"country"`
}

// bankPurgeTargetJSON names the connection.
type bankPurgeTargetJSON struct {
	ConnectionID banking.ConnectionID     `json:"connection_id"`
	Provider     string                   `json:"provider"`
	Application  string                   `json:"application"`
	Institution  bankPurgeInstitutionJSON `json:"institution"`
}

type bankPurgePreviewJSON struct {
	bankPurgeTargetJSON
	Status banking.ConnectionStatus `json:"status"`
	// CanPurge is false while Refusals, error codes of the purge, is not
	// empty; Confirmation is then null, so a refused preview cannot be
	// confirmed.
	CanPurge     bool    `json:"can_purge"`
	Refusals     []Code  `json:"refusals"`
	Confirmation *string `json:"confirmation"`
	bankPurgeCountsJSON
	AsOf    time.Time `json:"as_of"`
	Version int64     `json:"version"`
}

type bankPurgedJSON struct {
	bankPurgeTargetJSON
	PurgedAt time.Time `json:"purged_at"`
	// BackupFile is the name (no directory) of the backup written before, next
	// to the database. It still holds the deleted data.
	BackupFile string `json:"backup_file"`
	bankPurgeCountsJSON
}

func toPurgeTarget(c banking.Connection) bankPurgeTargetJSON {
	return bankPurgeTargetJSON{ConnectionID: c.ID, Provider: c.Provider, Application: c.Application,
		Institution: bankPurgeInstitutionJSON{ID: c.Institution.ID, Name: c.Institution.Name, Country: c.Institution.Country}}
}

func toPurgeCounts(p banking.PurgePlan) bankPurgeCountsJSON {
	return bankPurgeCountsJSON{
		Deleted: bankPurgeDeletedJSON{Accounts: p.Accounts, Balances: p.Balances, Transactions: p.Transactions, RefreshRuns: p.RefreshRuns,
			MerchantEnrichments: p.Enrichments, DerivedAssignments: p.DerivedAssignments, DerivedMatches: p.DerivedMatches, DerivedDetails: p.DerivedDetails},
		RemovedDecisions: bankPurgeRemovedJSON{MerchantDecisions: p.Removed.MerchantDecisions, Assignments: p.Removed.Assignments,
			BucketMembers: p.Removed.BucketMembers, TransferMarks: p.Removed.TransferMarks, AccountPurposes: p.Removed.AccountPurposes, TransactionDetails: p.Removed.TransactionDetails, IncomeLinks: p.Removed.IncomeLinks},
		KeptMatches: bankPurgeKeptJSON{PaidEvidence: p.Snapshots.PaidEvidence, WithinTolerance: p.Snapshots.Tolerance,
			ReplacingManualPayments: p.Snapshots.Replacing, OtherHistory: p.Snapshots.History,
			ClosedSuggestions: p.Snapshots.ClosedSuggestions, Occurrences: p.Occurrences},
		Changed: bankPurgeChangedJSON{SuggestionsSuperseded: p.SupersededSuggestions, AlertsResolved: p.ResolvedAlerts,
			IncomeArrivals: p.IncomeArrivals, IncomesWithoutAccount: p.IncomesWithoutAccount},
	}
}

func toPurgePreview(p banking.PurgePlan, at time.Time) bankPurgePreviewJSON {
	out := bankPurgePreviewJSON{bankPurgeTargetJSON: toPurgeTarget(p.Connection), Status: p.Connection.Status, Refusals: []Code{},
		bankPurgeCountsJSON: toPurgeCounts(p), AsOf: at.UTC(), Version: p.Connection.Version}
	if p.Connection.Status != banking.ConnectionDisconnected {
		out.Refusals = append(out.Refusals, CodePurgeConnected)
	}
	if p.RefreshRunning {
		out.Refusals = append(out.Refusals, CodeRefreshInProgress)
	}
	if len(out.Refusals) == 0 {
		out.CanPurge, out.Confirmation = true, &p.Fingerprint
	}
	return out
}

// registerBankPurge registers the preview and the purge. There is no DELETE on
// a connection, so a generic client or a Terraform resource cannot delete bank
// facts by destroying one; the purge is a sensitive write, which MCP cannot
// make.
func registerBankPurge(s *Server, svc *bankconnect.Service, item string, connID func(*http.Request) (banking.ConnectionID, error)) {
	s.HandleAPI("GET "+item+"/purge-preview", Requires(grantConnectionsRead), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, err := connID(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		plan, at, err := svc.PlanPurge(r.Context(), id)
		if err != nil {
			WriteError(w, r, bankError(w, err))
			return
		}
		SetVersion(w, plan.Connection.Version)
		WriteJSON(w, http.StatusOK, toPurgePreview(plan, at))
	}))

	s.HandleAPI("POST "+item+"/purge", Requires(grantConnectionsWrite).WithRecentAuth().WithRootToken(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, err := connID(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		doc, err := decodeBankBody(r, "confirmation", "version")
		if err != nil {
			WriteError(w, r, err)
			return
		}
		confirmation, err := bodyString(doc, "confirmation", true, 128)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		var bodyVersion *int64
		if raw, ok := doc["version"]; ok && !isJSONNull(raw) {
			var n int64
			if json.Unmarshal(raw, &n) != nil || n < 1 {
				WriteError(w, r, Validation("version", "version must be a positive integer"))
				return
			}
			bodyVersion = &n
		}
		expected, err := ExpectedVersion(r, bodyVersion)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		done, err := svc.Purge(r.Context(), matchActor(r), id, expected, confirmation)
		var vc *resource.VersionConflictError
		switch {
		case err == nil:
			WriteJSON(w, http.StatusOK, bankPurgedJSON{bankPurgeTargetJSON: toPurgeTarget(done.Plan.Connection), PurgedAt: done.At,
				BackupFile: done.Backup, bankPurgeCountsJSON: toPurgeCounts(done.Plan)})
		case errors.As(err, &vc):
			if cur, gerr := svc.View(r.Context(), id); gerr == nil {
				err = VersionConflict(cur.Connection.Version, toBankConnectionJSON(cur))
			}
			WriteError(w, r, err)
		case errors.Is(err, context.DeadlineExceeded):
			WriteError(w, r, &Error{Status: http.StatusServiceUnavailable, Code: CodeUnavailable,
				Message: "the backup and the deletion did not finish in the time a request has, so nothing was deleted; use ledger purge connection on the host, with the server stopped", Cause: err})
		default:
			WriteError(w, r, bankError(w, err))
		}
	}))
}
