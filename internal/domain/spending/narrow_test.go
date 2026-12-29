package spending

import "testing"

func TestQueryKeeps(t *testing.T) {
	parents := map[string]string{"bread": "food"}
	bread := Info{CategoryID: "bread", LabelIDs: []string{"trip"}, MerchantID: "m"}
	for _, c := range []struct {
		name string
		q    Query
		info Info
		want bool
	}{
		{"no filter keeps cash", Query{}, Info{Kind: KindCash}, true},
		{"parent category", Query{CategoryID: "food"}, bread, true},
		{"other category", Query{CategoryID: "car"}, bread, false},
		{"without category", Query{CategoryID: Without}, Info{}, true},
		{"without category, has one", Query{CategoryID: Without}, bread, false},
		{"label", Query{LabelID: "trip"}, bread, true},
		{"label and another merchant", Query{LabelID: "trip", MerchantID: "n"}, bread, false},
		{"a label counts cash, as its line does", Query{LabelID: "trip"}, Info{LabelIDs: []string{"trip"}, Kind: KindCash}, true},
		{"set apart is not in a group", Query{CategoryID: "food"}, Info{CategoryID: "food", Kind: KindCash}, false},
	} {
		if got := c.q.keeps(c.info, parents); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}
