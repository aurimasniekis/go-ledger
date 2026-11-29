package rules_test

import (
	"os"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

func TestMain(m *testing.M) { os.Exit(storetest.RunSeeded(m)) }
