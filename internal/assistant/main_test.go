package assistant

import (
	"os"
	"testing"

	"github.com/aurimasniekis/go-x/claude/headless/headlesstest"
)

func TestMain(m *testing.M) {
	headlesstest.Main()
	os.Exit(m.Run())
}
