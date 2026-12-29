package assistant

import (
	"strconv"
	"sync"
)

// refs gives Ledger's IDs short names for one session, such as t1 or c4. What
// has no name cannot be asked for or answered, and no ID leaves Ledger.
type refs struct {
	prefix string

	mu   sync.Mutex
	ids  []string
	byID map[string]string
}

func newRefs(prefix string) *refs { return &refs{prefix: prefix, byID: map[string]string{}} }

// ref returns the name of id, a new one the first time.
func (r *refs) ref(id string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if name, ok := r.byID[id]; ok {
		return name
	}
	r.ids = append(r.ids, id)
	name := r.prefix + strconv.Itoa(len(r.ids))
	r.byID[id] = name
	return name
}

// known returns the name of id, or "" when it has none.
func (r *refs) known(id string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.byID[id]
}

// id returns the ID behind a name.
func (r *refs) id(name string) (string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(name) < 2 || name[:1] != r.prefix {
		return "", false
	}
	n, err := strconv.Atoi(name[1:])
	if err != nil || n < 1 || n > len(r.ids) || r.byID[r.ids[n-1]] != name {
		return "", false
	}
	return r.ids[n-1], true
}
