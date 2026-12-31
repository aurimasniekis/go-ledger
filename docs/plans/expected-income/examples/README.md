# Example answers

One file per answer of the routes of the [plan](../README.md). The figures are its worked examples; `openapi.yaml` is the contract.

| File | Route |
| - | - |
| `estimate-a.json`, `estimate-b.json`, `estimate-c.json` | `GET /estimate?until=2027-01-31`, examples A, B and C |
| `estimate-b.json` | Also the preview of B: `GET /estimate?until=2027-01-31&try_occurrence=…&try_income=…&try_day=2027-01-15`; the answer is the same before and after saving |
| `estimate-c.json` | Also the preview of C: `GET /estimate?until=2027-01-31&try_commitment=…&try_income=…&try_pick=after` |
| `estimate-waiting.json`, `estimate-late.json` | The same, example E on the 14th (the salary counts on the 15th) and on the 16th (late, not counted) |
| `outlook-items-a.json` | `GET /outlook/items?through=2027-01`, example A |
| `month-income-a.json` | The `income` member of `GET /occurrences/summary?month=2027-01`, example A |
| `expected-incomes.json` | `GET /expected-incomes` |
| `expected-income.json` | `POST` (201), `GET` and `PATCH /expected-incomes/{id}`; `DELETE` answers 204 |
| `expected-income-days.json` | `GET /expected-income-days?from=2026-12-01&to=2027-01-31` |
| `expected-income-day-late.json`, `expected-income-day-question.json` | One day: also the answer of `PUT` and `DELETE …/decision` and `…/arrivals/{transaction_id}` |
| `expected-income-offers.json` | `GET /expected-income-offers`; the dismissal routes answer 204 |
| `expected-income-split-new.json` | The body of `POST /expected-income-splits`: 2,500.00, 40 % on the 15th, the rest on the last working day |
| `expected-income-split.json` | `POST` (201), `GET` and `PATCH /expected-income-splits/{id}`; `DELETE` answers 204 |
| `expected-income-splits.json` | `GET /expected-income-splits` |
| `expected-income-split-amounts.json` | `POST /expected-income-splits/amounts` with `{"amount": …, "parts": [{"share": "percent", "percent": "40"}, {"share": "rest"}]}` |
| `expected-income-part.json` | `GET /expected-incomes/{id}` of its first part: `split` is there only for a part, also on a day |
| `expected-income-offers-split.json` | `GET /expected-income-offers` when one payer pays twice a month |
| `paid-from-every-time.json` | `GET` and `PUT /commitments/{id}/paid-from`; `DELETE` answers 204 |
| `paid-from-once.json` | `PUT /occurrences/{id}/paid-from`; `DELETE` answers 204 |

`GET /attention` gains `"income_questions": 2`, or null without income:read.

Bodies: `{"decision": "complete"}`, `{"state": "confirmed"}`, `{"income_id": "…", "pick": "on_or_before"}`,
`{"income_id": "…", "scheduled_date": "2027-01-29"}` or `{"income_id": null, "scheduled_date": null}` (by its date). A new
expected income is the `draft` of an offer.
