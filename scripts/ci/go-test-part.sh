#!/bin/sh
# Splits `make test` into the parts of the "go test (race)" matrix in .github/workflows/ci.yml, by the package times
# measured on the hosted runner.
#
#   scripts/ci/go-test-part.sh PART TOTAL   run one part (TOTAL must equal PARTS below)
#
# Nothing can fall out of the split: the last part is every package of `go list ./...` that no other part names, so a
# new package lands there. internal/store is too long for one part and is cut at one test: part 2 runs only that test,
# part 3 runs everything except it (-skip with the same pattern), so a new test lands in part 3.
# Local runs do not use this script: `make test` still runs ./... in one go.
set -eu
# Sorting and whole-line matching must not depend on the locale.
export LC_ALL=C

PARTS=6
# Part 1.
PART1="cmd/ledger"
# Parts 2 and 3.
SPLIT_PKG="internal/store"
SPLIT_TEST="TestMigrationHarness"
# Parts 4 and 5. Part 6 is the rest.
PART4="internal/store/decisions internal/outbox internal/store/merchants"
PART5="internal/store/matches internal/store/organisation internal/store/occurrences internal/reporting"

module=$(go list -m)
all=$(go list ./...)
# full NAME...: the import paths of the directories named above.
full() {
  for p in "$@"; do echo "$module/$p"; done
}
# shellcheck disable=SC2086
named=$(full $PART1 $SPLIT_PKG $PART4 $PART5)

check() {
  for p in $named; do
    printf '%s\n' "$all" | grep -qxF "$p" || { echo "go-test-part: $p is named but is not a package" >&2; exit 1; }
  done
  twice=$(printf '%s\n' "$named" | sort | uniq -d)
  [ -z "$twice" ] || { echo "go-test-part: named twice: $twice" >&2; exit 1; }
  grep -qE "^func $SPLIT_TEST\(" "$SPLIT_PKG"/*_test.go || {
    echo "go-test-part: $SPLIT_PKG has no $SPLIT_TEST any more; choose the split again" >&2
    exit 1
  }
}

# run FLAGS PACKAGE...: `make test` on these packages. An empty list would make go test run the current directory only.
run() {
  flags=$1
  shift
  [ "$#" -gt 0 ] || { echo "go-test-part: no packages for this part" >&2; exit 1; }
  echo "go-test-part: $# package(s): $*"
  exec make test TEST_PKGS="$*" TEST_FLAGS="$flags"
}

[ "$#" -eq 2 ] || { echo "usage: $0 PART TOTAL" >&2; exit 2; }
[ "$2" -eq "$PARTS" ] || { echo "go-test-part: the workflow runs $2 parts, this script has $PARTS" >&2; exit 1; }
check

# The lists are split into words on purpose. The $$ is a single $ once make has read the variable.
# shellcheck disable=SC2046,SC2086
case "$1" in
  1) run "" $(full $PART1) ;;
  2) run "-run=^$SPLIT_TEST\$\$" $(full $SPLIT_PKG) ;;
  3) run "-skip=^$SPLIT_TEST\$\$" $(full $SPLIT_PKG) ;;
  4) run "" $(full $PART4) ;;
  5) run "" $(full $PART5) ;;
  6) run "" $(printf '%s\n' "$all" | grep -vxF "$named") ;;
  *) echo "go-test-part: no part $1" >&2; exit 2 ;;
esac
