package main

import (
	"context"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

func timeText(t *time.Time) string {
	if t == nil {
		return "-"
	}
	return t.UTC().Format(time.RFC3339)
}

func countsText(c map[string]int) string {
	var parts []string
	for k, v := range c {
		parts = append(parts, k+"="+strconv.Itoa(v))
	}
	slices.Sort(parts)
	return strings.Join(parts, " ")
}

func jobLastText(j ledgerclient.Job) string {
	switch {
	case j.Running:
		return "running"
	case j.On != nil && !*j.On:
		return "off"
	case j.LastRun != nil:
		return j.LastRun.State + " " + timeText(&j.LastRun.StartedAt)
	case j.LastLooked != nil:
		return "nothing to do " + timeText(j.LastLooked)
	case j.On != nil:
		return "on"
	}
	return "-"
}

func jobsList(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("jobs list")
	l := addListFlags(fs)
	return runList(m, fs, args, l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.Job], error) {
		return cl.ListJobs(ctx, o)
	}, []string{"NAME", "TITLE", "LAST", "NEXT"}, func(j ledgerclient.Job) []any {
		return []any{j.Name, j.Title, jobLastText(j), timeText(j.NextRun)}
	})
}

func jobsRuns(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("jobs runs")
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		say(m.stderr, fs.Name()+": a job name is required as the first argument")
		return 2
	}
	job := args[0]
	subject := fs.String("subject", "", "")
	l := addListFlags(fs)
	return runList(m, fs, args[1:], l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.JobRun], error) {
		return cl.ListJobRuns(ctx, job, *subject, o)
	}, []string{"ID", "STARTED", "STATE", "TRIGGER", "SUBJECT", "COUNTS"}, func(r ledgerclient.JobRun) []any {
		return []any{r.ID, timeText(&r.StartedAt), r.State, r.Trigger, deref(r.Subject), countsText(r.Counts)}
	})
}

func jobsLog(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("jobs log")
	if len(args) == 0 || strings.HasPrefix(args[0], "-") {
		say(m.stderr, fs.Name()+": a run ID is required as the first argument")
		return 2
	}
	id := args[0]
	l := addListFlags(fs)
	return runList(m, fs, args[1:], l, func(ctx context.Context, cl *ledgerclient.Client, o ledgerclient.ListOptions) (ledgerclient.Page[ledgerclient.JobRunLine], error) {
		return cl.ListJobRunLines(ctx, id, o)
	}, []string{"TIME", "LEVEL", "MESSAGE"}, func(line ledgerclient.JobRunLine) []any {
		return []any{timeText(&line.At), line.Level, line.Message}
	})
}

func jobsRun(m *mgmt, _ context.Context, args []string) int {
	fs := m.flags("jobs run")
	var in ledgerclient.JobStart
	fs.StringVar(&in.Subject, "subject", "", "")
	fs.IntVar(&in.Count, "count", 0, "")
	job, rc := m.parse(fs, args, true)
	if rc != 0 {
		return max(rc, 0)
	}
	return m.call(func(ctx context.Context, c *ledgerclient.Client) error {
		j, err := c.StartJob(ctx, job, in)
		if err != nil {
			return err
		}
		return m.emit(j, func(w io.Writer) { _, _ = fmt.Fprintln(w, "started", printable(j.Name)) })
	})
}
