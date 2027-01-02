package ledgerclient

import "net/http"

// operation is one OpenAPI operation the client implements. TestOperations
// compares this table with openapi.yaml: method, path, operationId and query
// parameters must match, and every documented operation must be here or in
// the test's list of deliberate exclusions.
type operation struct {
	ID     string
	Method string
	Path   string
	// Query lists the documented query parameter names (including the shared
	// limit and cursor) in the order the OpenAPI document gives them.
	Query []string
}

var (
	opGetMe        = operation{ID: "getMe", Method: http.MethodGet, Path: "/me"}
	opGetGrants    = operation{ID: "getGrantVocabulary", Method: http.MethodGet, Path: "/grants"}
	opListAudit    = operation{ID: "listAuditEntries", Method: http.MethodGet, Path: "/audit", Query: []string{"limit", "cursor", "action", "action[prefix]", "actor_kind", "actor_user_id", "actor_token_id", "target_type", "target_id", "at[gte]", "at[lt]"}}
	opListUsers    = operation{ID: "listUsers", Method: http.MethodGet, Path: "/users", Query: []string{"limit", "cursor", "role", "disabled", "username[prefix]"}}
	opCreateUser   = operation{ID: "createUser", Method: http.MethodPost, Path: "/users"}
	opGetUser      = operation{ID: "getUser", Method: http.MethodGet, Path: "/users/{id}"}
	opUpdateUser   = operation{ID: "updateUser", Method: http.MethodPatch, Path: "/users/{id}"}
	opListCommit   = operation{ID: "listCommitments", Method: http.MethodGet, Path: "/commitments", Query: []string{"limit", "cursor", "category_id", "label_id", "kind", "priority", "currency"}}
	opCreateCommit = operation{ID: "createCommitment", Method: http.MethodPost, Path: "/commitments"}
	opGetCommit    = operation{ID: "getCommitment", Method: http.MethodGet, Path: "/commitments/{id}"}
	opUpdateCommit = operation{ID: "updateCommitment", Method: http.MethodPatch, Path: "/commitments/{id}"}
	opDeleteCommit = operation{ID: "deleteCommitment", Method: http.MethodDelete, Path: "/commitments/{id}"}
	opPreviewCmt   = operation{ID: "previewCommitmentUpdate", Method: http.MethodPost, Path: "/commitments/{id}/preview"}
	opCommitHist   = operation{ID: "listCommitmentOccurrences", Method: http.MethodGet, Path: "/commitments/{id}/occurrences", Query: []string{"limit", "cursor"}}
	opListOccur    = operation{ID: "listOccurrences", Method: http.MethodGet, Path: "/occurrences", Query: []string{"limit", "cursor", "category_id", "label_id", "month", "due_date[gte]", "due_date[lte]", "commitment_id", "include_cancelled"}}
	opGetOccur     = operation{ID: "getOccurrence", Method: http.MethodGet, Path: "/occurrences/{id}"}
	opGetAttention = operation{ID: "getAttention", Method: http.MethodGet, Path: "/attention"}
	opMatchCounts  = operation{ID: "getPaymentMatchCounts", Method: http.MethodGet, Path: "/payment-matches/counts"}
	opGetOutlook   = operation{ID: "getOutlook", Method: http.MethodGet, Path: "/outlook", Query: []string{"through", "currency", "bucket"}}

	opListManualPayments  = operation{ID: "listManualPayments", Method: http.MethodGet, Path: "/occurrences/{id}/manual-payments", Query: []string{"limit", "cursor"}}
	opRecordManualPayment = operation{ID: "recordManualPayment", Method: http.MethodPost, Path: "/occurrences/{id}/manual-payments"}
	opGetManualPayment    = operation{ID: "getManualPayment", Method: http.MethodGet, Path: "/occurrences/{id}/manual-payments/{payment_id}"}
	opDeleteManualPayment = operation{ID: "deleteManualPayment", Method: http.MethodDelete, Path: "/occurrences/{id}/manual-payments/{payment_id}"}
	opSetOverride         = operation{ID: "setOccurrenceStatusOverride", Method: http.MethodPut, Path: "/occurrences/{id}/status-override"}
	opUndoOverride        = operation{ID: "undoOccurrenceStatusOverride", Method: http.MethodDelete, Path: "/occurrences/{id}/status-override"}

	opSetExpected     = operation{ID: "setOccurrenceExpectedAmount", Method: http.MethodPut, Path: "/occurrences/{id}/expected-amount"}
	opUndoExpected    = operation{ID: "undoOccurrenceExpectedAmount", Method: http.MethodDelete, Path: "/occurrences/{id}/expected-amount"}
	opPreviewExpected = operation{ID: "previewOccurrenceExpectedAmount", Method: http.MethodPost, Path: "/occurrences/{id}/expected-amount/preview"}

	opListMatches    = operation{ID: "listPaymentMatches", Method: http.MethodGet, Path: "/payment-matches", Query: []string{"limit", "cursor", "order", "category_id", "label_id", "transaction_id", "occurrence_id", "state", "origin", "needs_review"}}
	opCreateMatch    = operation{ID: "createPaymentMatch", Method: http.MethodPost, Path: "/payment-matches"}
	opGetMatch       = operation{ID: "getPaymentMatch", Method: http.MethodGet, Path: "/payment-matches/{id}"}
	opConfirmMatch   = operation{ID: "confirmPaymentMatch", Method: http.MethodPost, Path: "/payment-matches/{id}/confirm"}
	opRejectMatch    = operation{ID: "rejectPaymentMatch", Method: http.MethodPost, Path: "/payment-matches/{id}/reject"}
	opUnmatchMatch   = operation{ID: "unmatchPaymentMatch", Method: http.MethodPost, Path: "/payment-matches/{id}/unmatch"}
	opUnconfirmMatch = operation{ID: "unconfirmPaymentMatch", Method: http.MethodPost, Path: "/payment-matches/{id}/unconfirm"}
	opUnrejectMatch  = operation{ID: "unrejectPaymentMatch", Method: http.MethodPost, Path: "/payment-matches/{id}/unreject"}
	opRejectGroup    = operation{ID: "rejectPaymentMatchGroup", Method: http.MethodPost, Path: "/payment-matches/reject-group"}
	opUnrejectGroup  = operation{ID: "unrejectPaymentMatchGroup", Method: http.MethodPost, Path: "/payment-matches/unreject-group"}
	opReplaceMatch   = operation{ID: "confirmPaymentMatchReplacing", Method: http.MethodPost, Path: "/payment-matches/{id}/confirm-replacing"}
	opCorrectMatch   = operation{ID: "correctPaymentMatch", Method: http.MethodPost, Path: "/payment-matches/{id}/correct"}
	opReverseMatch   = operation{ID: "reversePaymentMatch", Method: http.MethodPost, Path: "/payment-matches/{id}/reverse"}
	opRunMatching    = operation{ID: "runPaymentMatching", Method: http.MethodPost, Path: "/payment-matching/runs"}
	opLatestMatching = operation{ID: "getLatestPaymentMatchingRun", Method: http.MethodGet, Path: "/payment-matching/runs/latest"}

	opPreviewSuggestionRun = operation{ID: "previewSuggestionRun", Method: http.MethodGet, Path: "/suggestion-runs/preview", Query: []string{"task", "from"}}
	opStartSuggestionRun   = operation{ID: "startSuggestionRun", Method: http.MethodPost, Path: "/suggestion-runs"}
	opLatestSuggestionRun  = operation{ID: "getLatestSuggestionRun", Method: http.MethodGet, Path: "/suggestion-runs/latest"}
	opStopSuggestionRun    = operation{ID: "stopSuggestionRun", Method: http.MethodPost, Path: "/suggestion-runs/{id}/stop"}

	opListDeferrals        = operation{ID: "listDeferralPlans", Method: http.MethodGet, Path: "/deferral-plans", Query: []string{"limit", "cursor", "occurrence_id", "commitment_id", "state", "planned_month"}}
	opCreateDeferral       = operation{ID: "createDeferralPlan", Method: http.MethodPost, Path: "/deferral-plans"}
	opGetDeferral          = operation{ID: "getDeferralPlan", Method: http.MethodGet, Path: "/deferral-plans/{id}"}
	opReviseDeferral       = operation{ID: "reviseDeferralPlan", Method: http.MethodPatch, Path: "/deferral-plans/{id}"}
	opUndoDeferral         = operation{ID: "undoDeferralPlan", Method: http.MethodPost, Path: "/deferral-plans/{id}/undo"}
	opDeferralHistory      = operation{ID: "listDeferralPlanHistory", Method: http.MethodGet, Path: "/deferral-plans/{id}/history", Query: []string{"limit", "cursor"}}
	opAddDeferralAdjust    = operation{ID: "addDeferralAdjustment", Method: http.MethodPost, Path: "/deferral-plans/{id}/adjustments"}
	opRemoveDeferralAdjust = operation{ID: "removeDeferralAdjustment", Method: http.MethodDelete, Path: "/deferral-plans/{id}/adjustments/{adjustment_id}"}
	opMarkAdjustmentPaid   = operation{ID: "markDeferralAdjustmentPaid", Method: http.MethodPost, Path: "/deferral-plans/{id}/adjustments/{adjustment_id}/paid"}
	opUnmarkAdjustmentPaid = operation{ID: "unmarkDeferralAdjustmentPaid", Method: http.MethodPost, Path: "/deferral-plans/{id}/adjustments/{adjustment_id}/unpaid"}

	opListTokens                      = operation{ID: "listTokens", Method: http.MethodGet, Path: "/tokens", Query: []string{"limit", "cursor", "owner_id"}}
	opGetToken                        = operation{ID: "getToken", Method: http.MethodGet, Path: "/tokens/{id}"}
	opRevokeToken                     = operation{ID: "revokeToken", Method: http.MethodDelete, Path: "/tokens/{id}"}
	opListBankApps                    = operation{ID: "listBankApplications", Method: http.MethodGet, Path: "/bank-applications"}
	opCreateBankApp                   = operation{ID: "createBankApplication", Method: http.MethodPost, Path: "/bank-applications"}
	opGetBankApp                      = operation{ID: "getBankApplication", Method: http.MethodGet, Path: "/bank-applications/{application}"}
	opUpdateBankApp                   = operation{ID: "updateBankApplication", Method: http.MethodPatch, Path: "/bank-applications/{application}"}
	opDeleteBankApp                   = operation{ID: "deleteBankApplication", Method: http.MethodDelete, Path: "/bank-applications/{application}"}
	opListBankInstitutions            = operation{ID: "listBankInstitutions", Method: http.MethodGet, Path: "/bank-applications/{application}/institutions", Query: []string{"country"}}
	opListBankAccounts                = operation{ID: "listBankAccounts", Method: http.MethodGet, Path: "/bank-accounts", Query: []string{"limit", "cursor", "connection_id", "provider", "currency", "purpose", "no_longer_reported"}}
	opGetBankAccount                  = operation{ID: "getBankAccount", Method: http.MethodGet, Path: "/bank-accounts/{id}"}
	opSetBankAccountPurpose           = operation{ID: "setBankAccountPurpose", Method: http.MethodPut, Path: "/bank-accounts/{id}/purpose", Query: []string{"removed_version"}}
	opGetBankAccountPurpose           = operation{ID: "getBankAccountPurpose", Method: http.MethodGet, Path: "/bank-accounts/{id}/purpose"}
	opListBankAccountPurposes         = operation{ID: "listBankAccountPurposes", Method: http.MethodGet, Path: "/bank-account-purposes"}
	opSetBankAccountPurposeCounting   = operation{ID: "setBankAccountPurposeCounting", Method: http.MethodPut, Path: "/bank-account-purposes/{purpose}"}
	opResetBankAccountPurposeCounting = operation{ID: "resetBankAccountPurposeCounting", Method: http.MethodDelete, Path: "/bank-account-purposes/{purpose}"}
	opResetBankAccountPurpose         = operation{ID: "resetBankAccountPurpose", Method: http.MethodDelete, Path: "/bank-accounts/{id}/purpose"}
	opListBankAccountBalances         = operation{ID: "listBankAccountBalances", Method: http.MethodGet, Path: "/bank-accounts/{id}/balances", Query: []string{"limit", "cursor", "order", "type", "obtained_at[gte]", "obtained_at[lt]"}}
	opListTransactions                = operation{ID: "listTransactions", Method: http.MethodGet, Path: "/transactions", Query: []string{"limit", "cursor", "order", "account_id", "date[gte]", "date[lte]", "status", "reported", "direction", "match_state", "transfer", "category_id", "label_id", "kind", "reading", "origin", "counted", "set_apart", "currency", "merchant_id", "countable", "q"}}
	opCountTransactions               = operation{ID: "countTransactions", Method: http.MethodGet, Path: "/transactions/counts", Query: []string{"account_id", "date[gte]", "date[lte]", "status", "reported", "direction", "match_state", "transfer", "category_id", "label_id", "kind", "reading", "origin", "counted", "set_apart", "currency", "merchant_id", "countable", "q"}}
	opGetTransaction                  = operation{ID: "getTransaction", Method: http.MethodGet, Path: "/transactions/{id}"}
	opListBankConns                   = operation{ID: "listBankConnections", Method: http.MethodGet, Path: "/bank-connections", Query: []string{"limit", "cursor"}}
	opStartBankConn                   = operation{ID: "startBankConnection", Method: http.MethodPost, Path: "/bank-connections"}
	opGetBankConn                     = operation{ID: "getBankConnection", Method: http.MethodGet, Path: "/bank-connections/{id}"}
	opReconnectBankConn               = operation{ID: "reconnectBankConnection", Method: http.MethodPost, Path: "/bank-connections/{id}/reconnect"}
	opRefreshBankConn                 = operation{ID: "refreshBankConnection", Method: http.MethodPost, Path: "/bank-connections/{id}/refresh"}
	opDisconnectBankConn              = operation{ID: "disconnectBankConnection", Method: http.MethodPost, Path: "/bank-connections/{id}/disconnect"}
	opPreviewBankConnPurge            = operation{ID: "previewBankConnectionPurge", Method: http.MethodGet, Path: "/bank-connections/{id}/purge-preview"}
	opPurgeBankConn                   = operation{ID: "purgeBankConnection", Method: http.MethodPost, Path: "/bank-connections/{id}/purge"}

	opListRates    = operation{ID: "listRates", Method: http.MethodGet, Path: "/rates", Query: []string{"limit", "cursor", "provider", "source", "base", "quote", "date[gte]", "date[lte]"}}
	opRatesStatus  = operation{ID: "getRatesStatus", Method: http.MethodGet, Path: "/rates/status"}
	opRefreshRates = operation{ID: "refreshRates", Method: http.MethodPost, Path: "/rates/refreshes"}

	// Organisation (tasks O1 and O2, ADR-0053).
	opListRules           = operation{ID: "listRules", Method: http.MethodGet, Path: "/rules", Query: []string{"limit", "cursor", "archived", "enabled", "confirming", "purpose", "name[prefix]"}}
	opCreateRule          = operation{ID: "createRule", Method: http.MethodPost, Path: "/rules"}
	opEvaluateRule        = operation{ID: "evaluateRule", Method: http.MethodPost, Path: "/rules/evaluate"}
	opGetRule             = operation{ID: "getRule", Method: http.MethodGet, Path: "/rules/{id}"}
	opUpdateRule          = operation{ID: "updateRule", Method: http.MethodPatch, Path: "/rules/{id}"}
	opDeleteRule          = operation{ID: "deleteRule", Method: http.MethodDelete, Path: "/rules/{id}"}
	opArchiveRule         = operation{ID: "archiveRule", Method: http.MethodPost, Path: "/rules/{id}/archive"}
	opUnarchiveRule       = operation{ID: "unarchiveRule", Method: http.MethodPost, Path: "/rules/{id}/unarchive"}
	opListCategories      = operation{ID: "listCategories", Method: http.MethodGet, Path: "/categories", Query: []string{"limit", "cursor", "archived", "parent_id", "name[prefix]"}}
	opCreateCategory      = operation{ID: "createCategory", Method: http.MethodPost, Path: "/categories"}
	opGetCategory         = operation{ID: "getCategory", Method: http.MethodGet, Path: "/categories/{id}"}
	opUpdateCategory      = operation{ID: "updateCategory", Method: http.MethodPatch, Path: "/categories/{id}"}
	opArchiveCategory     = operation{ID: "archiveCategory", Method: http.MethodPost, Path: "/categories/{id}/archive"}
	opUnarchiveCategory   = operation{ID: "unarchiveCategory", Method: http.MethodPost, Path: "/categories/{id}/unarchive"}
	opDeleteCategory      = operation{ID: "deleteCategory", Method: http.MethodDelete, Path: "/categories/{id}", Query: []string{"reassign_to"}}
	opListLabels          = operation{ID: "listLabels", Method: http.MethodGet, Path: "/labels", Query: []string{"limit", "cursor", "archived", "name[prefix]"}}
	opCreateLabel         = operation{ID: "createLabel", Method: http.MethodPost, Path: "/labels"}
	opGetLabel            = operation{ID: "getLabel", Method: http.MethodGet, Path: "/labels/{id}"}
	opUpdateLabel         = operation{ID: "updateLabel", Method: http.MethodPatch, Path: "/labels/{id}"}
	opArchiveLabel        = operation{ID: "archiveLabel", Method: http.MethodPost, Path: "/labels/{id}/archive"}
	opUnarchiveLabel      = operation{ID: "unarchiveLabel", Method: http.MethodPost, Path: "/labels/{id}/unarchive"}
	opDeleteLabel         = operation{ID: "deleteLabel", Method: http.MethodDelete, Path: "/labels/{id}", Query: []string{"reassign_to"}}
	opListBuckets         = operation{ID: "listBuckets", Method: http.MethodGet, Path: "/buckets", Query: []string{"limit", "cursor", "archived", "name[prefix]"}}
	opCreateBucket        = operation{ID: "createBucket", Method: http.MethodPost, Path: "/buckets"}
	opGetBucket           = operation{ID: "getBucket", Method: http.MethodGet, Path: "/buckets/{id}"}
	opUpdateBucket        = operation{ID: "updateBucket", Method: http.MethodPatch, Path: "/buckets/{id}"}
	opArchiveBucket       = operation{ID: "archiveBucket", Method: http.MethodPost, Path: "/buckets/{id}/archive"}
	opUnarchiveBucket     = operation{ID: "unarchiveBucket", Method: http.MethodPost, Path: "/buckets/{id}/unarchive"}
	opDeleteBucket        = operation{ID: "deleteBucket", Method: http.MethodDelete, Path: "/buckets/{id}", Query: []string{"reassign_to"}}
	opListBucketMembers   = operation{ID: "listBucketMembers", Method: http.MethodGet, Path: "/buckets/{id}/members", Query: []string{"limit", "cursor"}}
	opAddBucketMember     = operation{ID: "addBucketMember", Method: http.MethodPut, Path: "/buckets/{id}/members/{object_type}/{object_id}"}
	opRemoveBucketMember  = operation{ID: "removeBucketMember", Method: http.MethodDelete, Path: "/buckets/{id}/members/{object_type}/{object_id}"}
	opGetObjectOrg        = operation{ID: "getObjectOrganisation", Method: http.MethodGet, Path: "/organisation/{object_type}/{object_id}"}
	opSetObjectCategory   = operation{ID: "setObjectCategory", Method: http.MethodPut, Path: "/organisation/{object_type}/{object_id}/category"}
	opResetObjectCategory = operation{ID: "resetObjectCategory", Method: http.MethodDelete, Path: "/organisation/{object_type}/{object_id}/category"}
	opAddObjectLabel      = operation{ID: "addObjectLabel", Method: http.MethodPut, Path: "/organisation/{object_type}/{object_id}/labels/{label_id}", Query: []string{"restore"}}
	opRemoveObjectLabel   = operation{ID: "removeObjectLabel", Method: http.MethodDelete, Path: "/organisation/{object_type}/{object_id}/labels/{label_id}"}

	// Merchants (tasks E1, E2, M1, E3; ADR-0051, ADR-0054, ADR-0058).
	opListMerchants                  = operation{ID: "listMerchants", Method: http.MethodGet, Path: "/merchants", Query: []string{"limit", "cursor", "archived"}}
	opCreateMerchant                 = operation{ID: "createMerchant", Method: http.MethodPost, Path: "/merchants"}
	opGetMerchant                    = operation{ID: "getMerchant", Method: http.MethodGet, Path: "/merchants/{id}"}
	opUpdateMerchant                 = operation{ID: "updateMerchant", Method: http.MethodPatch, Path: "/merchants/{id}"}
	opDeleteMerchant                 = operation{ID: "deleteMerchant", Method: http.MethodDelete, Path: "/merchants/{id}"}
	opArchiveMerchant                = operation{ID: "archiveMerchant", Method: http.MethodPost, Path: "/merchants/{id}/archive"}
	opUnarchiveMerchant              = operation{ID: "unarchiveMerchant", Method: http.MethodPost, Path: "/merchants/{id}/unarchive"}
	opAddMerchantAlias               = operation{ID: "addMerchantAlias", Method: http.MethodPost, Path: "/merchants/{id}/aliases"}
	opRemoveMerchantAlias            = operation{ID: "removeMerchantAlias", Method: http.MethodDelete, Path: "/merchants/{id}/aliases/{alias_id}"}
	opMergeMerchants                 = operation{ID: "mergeMerchants", Method: http.MethodPost, Path: "/merchants/{id}/merge"}
	opListMerchantSources            = operation{ID: "listMerchantSources", Method: http.MethodGet, Path: "/merchants/sources"}
	opGetTransactionMerchant         = operation{ID: "getTransactionMerchant", Method: http.MethodGet, Path: "/transactions/{id}/merchant"}
	opReviewTransactionMerchant      = operation{ID: "reviewTransactionMerchant", Method: http.MethodPut, Path: "/transactions/{id}/merchant/review"}
	opClearTransactionMerchantReview = operation{ID: "clearTransactionMerchantReview", Method: http.MethodDelete, Path: "/transactions/{id}/merchant/review"}

	// Monthly view (task C4, ADR-0034, ADR-0096).
	opGetMonthSummary = operation{ID: "getOccurrencesSummary", Method: http.MethodGet, Path: "/occurrences/summary", Query: []string{"category_id", "label_id", "month"}}

	// Sorting and the assistant (ADR-0122, ADR-0123).
	opListSortingRules         = operation{ID: "listSortingRules", Method: http.MethodGet, Path: "/sorting-rules", Query: []string{"limit", "cursor", "merchant_id", "category_id"}}
	opCreateSortingRule        = operation{ID: "createSortingRule", Method: http.MethodPost, Path: "/sorting-rules"}
	opPreviewSortingRules      = operation{ID: "previewSortingRules", Method: http.MethodPost, Path: "/sorting-rules/preview"}
	opListSortingRuleProposals = operation{ID: "listSortingRuleProposals", Method: http.MethodGet, Path: "/sorting-rules/proposals"}
	opGetSortingRule           = operation{ID: "getSortingRule", Method: http.MethodGet, Path: "/sorting-rules/{id}"}
	opUpdateSortingRule        = operation{ID: "updateSortingRule", Method: http.MethodPatch, Path: "/sorting-rules/{id}"}
	opDeleteSortingRule        = operation{ID: "deleteSortingRule", Method: http.MethodDelete, Path: "/sorting-rules/{id}"}
	opPreviewSortingRun        = operation{ID: "previewSortingRun", Method: http.MethodPost, Path: "/sorting-runs/preview"}
	opStartSortingRun          = operation{ID: "startSortingRun", Method: http.MethodPost, Path: "/sorting-runs"}
	opListSortingRuns          = operation{ID: "listSortingRuns", Method: http.MethodGet, Path: "/sorting-runs", Query: []string{"limit", "cursor", "kind"}}
	opGetSortingRun            = operation{ID: "getSortingRun", Method: http.MethodGet, Path: "/sorting-runs/{id}"}
	opListSortingRunChanges    = operation{ID: "listSortingRunChanges", Method: http.MethodGet, Path: "/sorting-runs/{id}/changes", Query: []string{"limit", "cursor"}}
	opStopSortingRun           = operation{ID: "stopSortingRun", Method: http.MethodPost, Path: "/sorting-runs/{id}/stop"}
	opUndoSortingRun           = operation{ID: "undoSortingRun", Method: http.MethodPost, Path: "/sorting-runs/{id}/undo"}
	opListSortingResults       = operation{ID: "listSortingResults", Method: http.MethodGet, Path: "/sorting-results", Query: []string{"limit", "cursor", "month", "by"}}
	opGetAssistant             = operation{ID: "getAssistant", Method: http.MethodGet, Path: "/assistant"}
	opGetAssistantConsent      = operation{ID: "getAssistantConsent", Method: http.MethodGet, Path: "/assistant/consent"}
	opGrantAssistantConsent    = operation{ID: "grantAssistantConsent", Method: http.MethodPost, Path: "/assistant/consent"}
	opRevokeAssistantConsent   = operation{ID: "revokeAssistantConsent", Method: http.MethodPost, Path: "/assistant/consent/revoke"}
	opListAssistantQuestions   = operation{ID: "listAssistantQuestions", Method: http.MethodGet, Path: "/assistant/questions", Query: []string{"limit", "cursor", "transaction_id"}}
	opAnswerAssistantQuestion  = operation{ID: "answerAssistantQuestion", Method: http.MethodPost, Path: "/transactions/{id}/question/answer"}

	// Cash flow and own-transfer marks (task B6a, ADR-0088).
	opGetSpending          = operation{ID: "getSpending", Method: http.MethodGet, Path: "/spending", Query: []string{"from", "to", "group_by", "account_id", "currency", "category_id", "label_id", "merchant_id"}}
	opListBudgets          = operation{ID: "listBudgets", Method: http.MethodGet, Path: "/budgets", Query: []string{"limit", "cursor", "month"}}
	opCreateBudget         = operation{ID: "createBudget", Method: http.MethodPost, Path: "/budgets"}
	opGetBudget            = operation{ID: "getBudget", Method: http.MethodGet, Path: "/budgets/{id}"}
	opUpdateBudget         = operation{ID: "updateBudget", Method: http.MethodPatch, Path: "/budgets/{id}"}
	opDeleteBudget         = operation{ID: "deleteBudget", Method: http.MethodDelete, Path: "/budgets/{id}"}
	opGetRecurringCosts    = operation{ID: "getRecurringCosts", Method: http.MethodGet, Path: "/recurring-costs", Query: []string{"group_by"}}
	opListIncomes          = operation{ID: "listExpectedIncomes", Method: http.MethodGet, Path: "/expected-incomes", Query: []string{"limit", "cursor"}}
	opCreateIncome         = operation{ID: "createExpectedIncome", Method: http.MethodPost, Path: "/expected-incomes"}
	opGetIncome            = operation{ID: "getExpectedIncome", Method: http.MethodGet, Path: "/expected-incomes/{id}"}
	opUpdateIncome         = operation{ID: "updateExpectedIncome", Method: http.MethodPatch, Path: "/expected-incomes/{id}"}
	opDeleteIncome         = operation{ID: "deleteExpectedIncome", Method: http.MethodDelete, Path: "/expected-incomes/{id}"}
	opListIncomeSplits     = operation{ID: "listExpectedIncomeSplits", Method: http.MethodGet, Path: "/expected-income-splits", Query: []string{"limit", "cursor"}}
	opCreateIncomeSplit    = operation{ID: "createExpectedIncomeSplit", Method: http.MethodPost, Path: "/expected-income-splits"}
	opCalculateIncomeSplit = operation{ID: "calculateExpectedIncomeSplit", Method: http.MethodPost, Path: "/expected-income-splits/amounts"}
	opGetIncomeSplit       = operation{ID: "getExpectedIncomeSplit", Method: http.MethodGet, Path: "/expected-income-splits/{id}"}
	opUpdateIncomeSplit    = operation{ID: "updateExpectedIncomeSplit", Method: http.MethodPatch, Path: "/expected-income-splits/{id}"}
	opDeleteIncomeSplit    = operation{ID: "deleteExpectedIncomeSplit", Method: http.MethodDelete, Path: "/expected-income-splits/{id}"}
	opListIncomeDays       = operation{ID: "listExpectedIncomeDays", Method: http.MethodGet, Path: "/expected-income-days", Query: []string{"from", "to", "income_id"}}
	opSetIncomeDecision    = operation{ID: "setExpectedIncomeDayDecision", Method: http.MethodPut, Path: "/expected-incomes/{id}/days/{scheduled_date}/decision"}
	opClearIncomeDecision  = operation{ID: "clearExpectedIncomeDayDecision", Method: http.MethodDelete, Path: "/expected-incomes/{id}/days/{scheduled_date}/decision"}
	opSetIncomeArrival     = operation{ID: "setExpectedIncomeArrival", Method: http.MethodPut, Path: "/expected-incomes/{id}/days/{scheduled_date}/arrivals/{transaction_id}"}
	opClearIncomeArrival   = operation{ID: "clearExpectedIncomeArrival", Method: http.MethodDelete, Path: "/expected-incomes/{id}/days/{scheduled_date}/arrivals/{transaction_id}"}
	opListIncomeOffers     = operation{ID: "listExpectedIncomeOffers", Method: http.MethodGet, Path: "/expected-income-offers"}
	opDismissIncomeOffer   = operation{ID: "dismissExpectedIncomeOffer", Method: http.MethodPut, Path: "/expected-income-offers/{key}/dismissal"}
	opRestoreIncomeOffer   = operation{ID: "restoreExpectedIncomeOffer", Method: http.MethodDelete, Path: "/expected-income-offers/{key}/dismissal"}
	opGetEstimate          = operation{ID: "getEstimate", Method: http.MethodGet, Path: "/estimate", Query: []string{"until", "currency", "try_occurrence", "try_commitment", "try_income", "try_day", "try_pick"}}
	opListOutlookItems     = operation{ID: "listOutlookItems", Method: http.MethodGet, Path: "/outlook/items", Query: []string{"through", "currency", "state", "bucket"}}
	opGetPaidFrom          = operation{ID: "getCommitmentPaidFrom", Method: http.MethodGet, Path: "/commitments/{id}/paid-from"}
	opSetPaidFrom          = operation{ID: "setCommitmentPaidFrom", Method: http.MethodPut, Path: "/commitments/{id}/paid-from"}
	opClearPaidFrom        = operation{ID: "clearCommitmentPaidFrom", Method: http.MethodDelete, Path: "/commitments/{id}/paid-from"}
	opSetPaidFromOnce      = operation{ID: "setOccurrencePaidFrom", Method: http.MethodPut, Path: "/occurrences/{id}/paid-from"}
	opClearPaidFromOnce    = operation{ID: "clearOccurrencePaidFrom", Method: http.MethodDelete, Path: "/occurrences/{id}/paid-from"}
	opGetContract          = operation{ID: "getCommitmentContract", Method: http.MethodGet, Path: "/commitments/{id}/contract"}
	opSetContract          = operation{ID: "setCommitmentContract", Method: http.MethodPut, Path: "/commitments/{id}/contract"}
	opDeleteContract       = operation{ID: "deleteCommitmentContract", Method: http.MethodDelete, Path: "/commitments/{id}/contract"}
	opListProposals        = operation{ID: "listCommitmentProposals", Method: http.MethodGet, Path: "/commitment-proposals", Query: []string{"limit", "cursor", "state"}}
	opAcceptProposal       = operation{ID: "acceptCommitmentProposal", Method: http.MethodPost, Path: "/commitment-proposals/{id}/accept"}
	opDismissProposal      = operation{ID: "dismissCommitmentProposal", Method: http.MethodPost, Path: "/commitment-proposals/{id}/dismiss"}
	opGetCashFlow          = operation{ID: "getCashFlow", Method: http.MethodGet, Path: "/cash-flow", Query: []string{"month"}}
	opGetTransferMark      = operation{ID: "getTransactionTransferMark", Method: http.MethodGet, Path: "/transactions/{id}/transfer-mark"}
	opSetTransferMark      = operation{ID: "setTransactionTransferMark", Method: http.MethodPut, Path: "/transactions/{id}/transfer-mark", Query: []string{"removed_version"}}
	opClearTransferMark    = operation{ID: "clearTransactionTransferMark", Method: http.MethodDelete, Path: "/transactions/{id}/transfer-mark"}

	// How a transaction is shown and merchant logos (ADR-0121).
	opSetTransactionDetail   = operation{ID: "setTransactionDetail", Method: http.MethodPut, Path: "/transactions/{id}/details/{field}"}
	opResetTransactionDetail = operation{ID: "resetTransactionDetail", Method: http.MethodDelete, Path: "/transactions/{id}/details/{field}"}
	opSetTransactionFeeOf    = operation{ID: "setTransactionFeeOf", Method: http.MethodPut, Path: "/transactions/{id}/fee-of"}
	opResetTransactionFeeOf  = operation{ID: "resetTransactionFeeOf", Method: http.MethodDelete, Path: "/transactions/{id}/fee-of"}
	opGetMerchantLogo        = operation{ID: "getMerchantLogo", Method: http.MethodGet, Path: "/merchants/{id}/logo", Query: []string{"v"}}
	opDeleteMerchantLogo     = operation{ID: "deleteMerchantLogo", Method: http.MethodDelete, Path: "/merchants/{id}/logo"}
	opRefreshMerchantLogo    = operation{ID: "refreshMerchantLogo", Method: http.MethodPost, Path: "/merchants/{id}/logo/refresh"}

	// Decision tasks (task L6c, ADR-0065).
	opListSuggestions       = operation{ID: "listSuggestions", Method: http.MethodGet, Path: "/suggestions", Query: []string{"limit", "cursor", "state", "task", "object_type", "object_id"}}
	opGetSuggestion         = operation{ID: "getSuggestion", Method: http.MethodGet, Path: "/suggestions/{id}"}
	opAcceptSuggestion      = operation{ID: "acceptSuggestion", Method: http.MethodPost, Path: "/suggestions/{id}/accept"}
	opCorrectSuggestion     = operation{ID: "correctSuggestion", Method: http.MethodPost, Path: "/suggestions/{id}/correct"}
	opRejectSuggestion      = operation{ID: "rejectSuggestion", Method: http.MethodPost, Path: "/suggestions/{id}/reject"}
	opRevertSuggestion      = operation{ID: "revertSuggestion", Method: http.MethodPost, Path: "/suggestions/{id}/revert"}
	opListDecisionConsents  = operation{ID: "listDecisionConsents", Method: http.MethodGet, Path: "/decision-consents", Query: []string{"limit", "cursor", "provider", "purpose", "state"}}
	opGetDecisionConsent    = operation{ID: "getDecisionConsent", Method: http.MethodGet, Path: "/decision-consents/{id}"}
	opGrantDecisionConsent  = operation{ID: "grantDecisionConsent", Method: http.MethodPost, Path: "/decision-consents"}
	opRevokeDecisionConsent = operation{ID: "revokeDecisionConsent", Method: http.MethodPost, Path: "/decision-consents/{id}/revoke"}
	opListAlertKinds        = operation{ID: "listAlertKinds", Method: http.MethodGet, Path: "/alert-kinds"}
	opListAlerts            = operation{ID: "listAlerts", Method: http.MethodGet, Path: "/alerts", Query: []string{"limit", "cursor", "state", "kind", "object_type", "object_id"}}
	opGetAlert              = operation{ID: "getAlert", Method: http.MethodGet, Path: "/alerts/{id}"}
	opDismissAlert          = operation{ID: "dismissAlert", Method: http.MethodPost, Path: "/alerts/{id}/dismiss"}

	opListJobs        = operation{ID: "listJobs", Method: http.MethodGet, Path: "/jobs", Query: []string{"limit", "cursor"}}
	opGetJob          = operation{ID: "getJob", Method: http.MethodGet, Path: "/jobs/{job}"}
	opListJobRuns     = operation{ID: "listJobRuns", Method: http.MethodGet, Path: "/jobs/{job}/runs", Query: []string{"limit", "cursor", "subject"}}
	opStartJob        = operation{ID: "startJob", Method: http.MethodPost, Path: "/jobs/{job}/runs"}
	opGetJobRun       = operation{ID: "getJobRun", Method: http.MethodGet, Path: "/job-runs/{id}"}
	opListJobRunLines = operation{ID: "listJobRunLines", Method: http.MethodGet, Path: "/job-runs/{id}/lines", Query: []string{"limit", "cursor"}}

	opListSettings         = operation{ID: "listSettings", Method: http.MethodGet, Path: "/settings"}
	opGetDeploymentSetting = operation{ID: "getDeploymentSettings", Method: http.MethodGet, Path: "/settings/deployment"}
	opGetSettingsGroup     = operation{ID: "getSettingsGroup", Method: http.MethodGet, Path: "/settings/{group}"}
	opUpdateSettingsGroup  = operation{ID: "updateSettingsGroup", Method: http.MethodPatch, Path: "/settings/{group}"}
	opResetSettingsGroup   = operation{ID: "resetSettingsGroup", Method: http.MethodDelete, Path: "/settings/{group}"}

	// Keyed decision settings (task S8, ADR-0066 point 8).
	opListDecisionProviders  = operation{ID: "listDecisionProviders", Method: http.MethodGet, Path: "/decision-providers"}
	opGetDecisionProvider    = operation{ID: "getDecisionProvider", Method: http.MethodGet, Path: "/decision-providers/{provider}"}
	opUpdateDecisionProvider = operation{ID: "updateDecisionProvider", Method: http.MethodPatch, Path: "/decision-providers/{provider}"}
	opResetDecisionProvider  = operation{ID: "resetDecisionProvider", Method: http.MethodDelete, Path: "/decision-providers/{provider}"}
	opListDecisionTasks      = operation{ID: "listDecisionTasks", Method: http.MethodGet, Path: "/decision-tasks"}
	opGetDecisionTask        = operation{ID: "getDecisionTask", Method: http.MethodGet, Path: "/decision-tasks/{task}"}
	opUpdateDecisionTask     = operation{ID: "updateDecisionTask", Method: http.MethodPatch, Path: "/decision-tasks/{task}"}
	opResetDecisionTask      = operation{ID: "resetDecisionTask", Method: http.MethodDelete, Path: "/decision-tasks/{task}"}

	// opCreateMyToken needs a root token of the root account (decision D25).
	opCreateMyToken = operation{ID: "createMyToken", Method: http.MethodPost, Path: "/auth/tokens"}
)

// operations is every implemented operation. Resources of tasks still in
// flight are added here, with a method and a test row, when their OpenAPI
// operations land.
var operations = []operation{
	opGetMe, opGetGrants, opListAudit,
	opListUsers, opCreateUser, opGetUser, opUpdateUser,
	opListCommit, opCreateCommit, opGetCommit, opUpdateCommit, opDeleteCommit, opPreviewCmt, opCommitHist,
	opListOccur, opGetOccur, opGetOutlook, opGetAttention,
	opListManualPayments, opRecordManualPayment, opGetManualPayment, opDeleteManualPayment,
	opSetOverride, opUndoOverride, opSetExpected, opUndoExpected, opPreviewExpected,
	opListMatches, opMatchCounts, opCreateMatch, opGetMatch, opConfirmMatch, opRejectMatch, opUnmatchMatch, opCorrectMatch, opReverseMatch, opUnconfirmMatch, opUnrejectMatch, opRejectGroup, opUnrejectGroup, opReplaceMatch,
	opRunMatching,
	opLatestMatching,
	opPreviewSuggestionRun, opStartSuggestionRun, opLatestSuggestionRun, opStopSuggestionRun,
	opListDeferrals, opCreateDeferral, opGetDeferral, opReviseDeferral, opUndoDeferral, opDeferralHistory, opAddDeferralAdjust, opRemoveDeferralAdjust, opMarkAdjustmentPaid, opUnmarkAdjustmentPaid,
	opPreviewBankConnPurge, opPurgeBankConn, opListBankApps, opCreateBankApp, opGetBankApp, opUpdateBankApp, opDeleteBankApp, opListBankInstitutions, opListBankConns, opStartBankConn, opGetBankConn, opListBankAccounts, opGetBankAccount, opGetBankAccountPurpose, opSetBankAccountPurpose, opResetBankAccountPurpose, opListBankAccountPurposes, opSetBankAccountPurposeCounting, opResetBankAccountPurposeCounting, opListBankAccountBalances, opListTransactions, opCountTransactions, opGetTransaction, opReconnectBankConn, opRefreshBankConn, opDisconnectBankConn,
	opListRates, opRatesStatus, opRefreshRates,
	opListSettings, opGetDeploymentSetting, opGetSettingsGroup, opUpdateSettingsGroup, opResetSettingsGroup,
	opListDecisionProviders, opGetDecisionProvider, opUpdateDecisionProvider, opResetDecisionProvider,
	opListDecisionTasks, opGetDecisionTask, opUpdateDecisionTask, opResetDecisionTask,
	opListTokens, opGetToken, opRevokeToken, opCreateMyToken,
	opListRules, opCreateRule, opEvaluateRule, opGetRule, opUpdateRule, opDeleteRule, opArchiveRule, opUnarchiveRule,
	opListCategories, opCreateCategory, opGetCategory, opUpdateCategory, opArchiveCategory, opUnarchiveCategory, opDeleteCategory, opListLabels, opCreateLabel, opGetLabel, opUpdateLabel, opArchiveLabel, opUnarchiveLabel, opDeleteLabel, opListBuckets, opCreateBucket, opGetBucket, opUpdateBucket, opArchiveBucket, opUnarchiveBucket, opDeleteBucket, opListBucketMembers, opAddBucketMember, opRemoveBucketMember, opGetObjectOrg, opSetObjectCategory, opResetObjectCategory, opAddObjectLabel, opRemoveObjectLabel,
	opListMerchants, opCreateMerchant, opGetMerchant, opUpdateMerchant, opDeleteMerchant, opArchiveMerchant, opUnarchiveMerchant, opAddMerchantAlias, opRemoveMerchantAlias, opMergeMerchants, opListMerchantSources,
	opGetTransactionMerchant, opReviewTransactionMerchant, opClearTransactionMerchantReview,
	opSetTransactionDetail, opResetTransactionDetail, opSetTransactionFeeOf, opResetTransactionFeeOf, opGetMerchantLogo, opDeleteMerchantLogo, opRefreshMerchantLogo,
	opGetMonthSummary,
	opGetCashFlow, opGetTransferMark, opSetTransferMark, opClearTransferMark,
	opListSuggestions, opGetSuggestion, opAcceptSuggestion, opCorrectSuggestion, opRejectSuggestion, opRevertSuggestion, opListAlertKinds, opListAlerts, opGetAlert, opDismissAlert,
	opListDecisionConsents, opGetDecisionConsent, opGrantDecisionConsent, opRevokeDecisionConsent,
	opListJobs, opGetJob, opListJobRuns, opStartJob, opGetJobRun, opListJobRunLines,
	opGetSpending, opListBudgets, opCreateBudget, opGetBudget, opUpdateBudget, opDeleteBudget, opGetRecurringCosts,
	opListIncomes, opCreateIncome, opGetIncome, opUpdateIncome, opDeleteIncome,
	opListIncomeSplits, opCreateIncomeSplit, opCalculateIncomeSplit, opGetIncomeSplit, opUpdateIncomeSplit, opDeleteIncomeSplit, opListIncomeDays, opSetIncomeDecision, opClearIncomeDecision, opSetIncomeArrival, opClearIncomeArrival, opListIncomeOffers, opDismissIncomeOffer, opRestoreIncomeOffer,
	opGetEstimate, opListOutlookItems, opGetPaidFrom, opSetPaidFrom, opClearPaidFrom, opSetPaidFromOnce, opClearPaidFromOnce,
	opGetContract, opSetContract, opDeleteContract, opListProposals, opAcceptProposal, opDismissProposal,
	opListSortingRules, opCreateSortingRule, opPreviewSortingRules, opListSortingRuleProposals, opGetSortingRule, opUpdateSortingRule, opDeleteSortingRule, opPreviewSortingRun, opStartSortingRun, opListSortingRuns, opGetSortingRun, opListSortingRunChanges, opStopSortingRun, opUndoSortingRun, opListSortingResults, opGetAssistant, opGetAssistantConsent, opGrantAssistantConsent, opRevokeAssistantConsent, opListAssistantQuestions, opAnswerAssistantQuestion,
}
