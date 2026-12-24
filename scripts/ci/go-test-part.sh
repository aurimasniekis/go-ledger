#!/bin/sh
# Splits `make test` into the parts of the "go test (race)" matrix in .github/workflows/ci.yml, by the package times
# measured on the hosted runner.
#
#   scripts/ci/go-test-part.sh PART TOTAL   run one part (TOTAL must equal PARTS below)
#   scripts/ci/go-test-part.sh --self-test [WORKFLOW]
#                                           check that the parts together run every test once, and that the part
#                                           counts in WORKFLOW (default .github/workflows/ci.yml) agree; runs no test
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

fail() {
  echo "go-test-part: self-test: $*" >&2
  status=1
}

# job_has WORKFLOW JOB LINE: the job has exactly this line.
job_has() {
  awk -v job="  $2:" '$0 == job { on = 1; next } /^  [^ #]/ { on = 0 } on' "$1" | grep -qxF -- "$3" ||
    fail "job $2 in $1 has no line '$(echo "$3" | sed 's/^ *//')'"
}

# matrix_is WORKFLOW JOB N: the job's matrix is the parts 1 to N and nothing else (no exclude or include).
matrix_is() {
  want="        part: [1"
  i=2
  while [ "$i" -le "$3" ]; do
    want="$want, $i"
    i=$((i + 1))
  done
  got=$(awk -v job="  $2:" '
    $0 == job { on = 1; next }
    /^  [^ #]/ { on = 0 }
    on && /^      matrix:/ { m = 1; next }
    m && /^ ? ? ? ? ? ?[^ #]/ { m = 0 }
    on && m && !/^ *(#.*)?$/' "$1")
  [ "$got" = "$want]" ] || fail "job $2 in $1: the matrix must be the parts 1 to $3, found: $(echo "$got" | tr -s ' \n' ' ')"
}

# workflow_counts WORKFLOW: the Go matrix has PARTS parts, and each job hands its own job count to what splits by it,
# so the Playwright shard total is the number of browser parts.
workflow_counts() {
  matrix_is "$1" go-test-part "$PARTS"
  shards=$(awk '/^  e2e-part:$/ { on = 1; next } /^  [^ #]/ { on = 0 }
    on && /^        part: \[/ { print gsub(/,/, ",") + 1; exit }' "$1")
  matrix_is "$1" e2e-part "${shards:-1}"
  for job in go-test-part e2e-part; do
    job_has "$1" "$job" '          PART: ${{ matrix.part }}'
    job_has "$1" "$job" '          PARTS: ${{ strategy.job-total }}'
  done
  job_has "$1" go-test-part '        run: sh scripts/ci/go-test-part.sh "$PART" "$PARTS"'
  job_has "$1" e2e-part '        run: make e2e E2E_ARGS="--shard=$PART/$PARTS"'
}

# record_parts DIR: runs every part for real, through make, with a go for make that only writes down its arguments.
# DIR/runs gets one line per package a part runs: package, part, -run pattern, -skip pattern (tab-separated, "-" for
# none).
record_parts() {
  printf '#!/bin/sh\nprintf "%%s\\n" "$@" > "$RECORD"\n' > "$1/go"
  chmod +x "$1/go"
  : > "$1/runs"
  part=1
  while [ "$part" -le "$PARTS" ]; do
    rm -f "$1/args"
    # Without the flags of an outer make, which could put another GO over this one and run the tests.
    (
      unset MAKEFLAGS MFLAGS MAKEOVERRIDES
      GO="$1/go" RECORD="$1/args" sh "$0" "$part" "$PARTS" > "$1/log" 2>&1
    ) || { fail "part $part did not run: $(cat "$1/log")"; part=$((part + 1)); continue; }
    [ -s "$1/args" ] || { fail "part $part did not call go"; part=$((part + 1)); continue; }
    run=- skip=- race='' value='' pkgs=''
    while IFS= read -r arg; do
      if [ -n "$value" ]; then value=''; continue; fi
      case "$arg" in
        test) ;;
        -race) race=1 ;;
        -timeout) value=1 ;;
        -run=*) run=${arg#-run=} ;;
        -skip=*) skip=${arg#-skip=} ;;
        -*) fail "part $part passes $arg to go test, which this check does not know" ;;
        *) pkgs="$pkgs $arg" ;;
      esac
    done < "$1/args"
    [ -n "$race" ] || fail "part $part runs without -race"
    case "$run$skip" in */*) fail "part $part selects subtests, which this check cannot count" ;; esac
    [ -n "$pkgs" ] || fail "part $part runs no package"
    for p in $pkgs; do
      printf '%s\t%s\t%s\t%s\n' "$p" "$part" "$run" "$skip" >> "$1/runs"
    done
    part=$((part + 1))
  done
}

# tests_of PACKAGE: its top-level tests, fuzz targets and examples, from the files go test would compile.
tests_of() {
  go list -f '{{$d := .Dir}}{{range .TestGoFiles}}{{$d}}/{{.}}{{"\n"}}{{end}}{{range .XTestGoFiles}}{{$d}}/{{.}}{{"\n"}}{{end}}' "$1" |
    while IFS= read -r f; do
      [ -z "$f" ] || sed -nE 's/^func ((Test|Fuzz|Example)([^a-z(][^([]*)?)\(.*/\1/p' "$f"
    done | grep -vx TestMain | sort -u
}

# self_test WORKFLOW: every package of `go list ./...` is run by exactly one part; for a package run by several parts
# or with -run or -skip, every top-level test is run by exactly one. What the parts run comes from running them.
self_test() {
  status=0
  workflow_counts "$1"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  record_parts "$tmp"
  for p in $(cut -f1 "$tmp/runs" | sort -u); do
    printf '%s\n' "$all" | grep -qxF "$p" || fail "$p is run but is not a package of ./..."
  done
  for p in $all; do
    awk -F '\t' -v p="$p" '$1 == p' "$tmp/runs" > "$tmp/pkg"
    if [ ! -s "$tmp/pkg" ]; then
      fail "$p is run by no part"
      continue
    fi
    parts=$(cut -f2 "$tmp/pkg" | tr '\n' ' ')
    # Run once and whole: nothing to count.
    awk -F '\t' 'NR > 1 || $3 != "-" || $4 != "-" { exit 1 }' "$tmp/pkg" && continue
    tests=$(tests_of "$p")
    if [ -z "$tests" ]; then
      [ "$(wc -l < "$tmp/pkg")" -eq 1 ] || fail "$p is run by parts $parts"
      continue
    fi
    wrong=$(printf '%s\n' "$tests" | awk -F '\t' '
      NR == FNR { run[NR] = $3; skip[NR] = $4; n = NR; next }
      {
        times = 0
        for (i = 1; i <= n; i++)
          if ((run[i] == "-" || $0 ~ run[i]) && (skip[i] == "-" || $0 !~ skip[i])) times++
        if (times != 1) { bad++; if (bad <= 5) printf " %s (%d times)", $0, times }
      }
      END { if (bad) printf " [%d in all]", bad }' "$tmp/pkg" -)
    [ -z "$wrong" ] || fail "$p, parts $parts: tests not run exactly once:$wrong"
  done
  [ "$status" -ne 0 ] || echo "go-test-part: self-test ok: $(printf '%s\n' "$all" | wc -l) packages in $PARTS parts"
  return "$status"
}

if [ "${1:-}" = --self-test ]; then
  self_test "${2:-.github/workflows/ci.yml}"
  exit
fi

[ "$#" -eq 2 ] || { echo "usage: $0 PART TOTAL | --self-test [WORKFLOW]" >&2; exit 2; }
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
