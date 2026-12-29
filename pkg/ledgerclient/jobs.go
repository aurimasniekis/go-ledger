package ledgerclient

import (
	"context"
	"net/url"
	"time"
)

// Job is one piece of background work as it stands.
type Job struct {
	Name        string     `json:"name"`
	Title       string     `json:"title"`
	Description string     `json:"description"`
	When        string     `json:"when"`
	Running     bool       `json:"running"`
	Startable   bool       `json:"startable"`
	CanStart    bool       `json:"can_start"`
	NeedsCount  bool       `json:"needs_count"`
	NeedsGrants []string   `json:"needs_grants"`
	On          *bool      `json:"on"`
	LastRun     *JobRun    `json:"last_run"`
	LastLooked  *time.Time `json:"last_looked_at"`
	NextRun     *time.Time `json:"next_run_at"`
}

// JobRun is one run of a job: counts, codes and Ledger ids only.
type JobRun struct {
	ID        string         `json:"id"`
	Job       string         `json:"job"`
	Subject   *string        `json:"subject"`
	Trigger   string         `json:"trigger"`
	State     string         `json:"state"`
	Counts    map[string]int `json:"counts"`
	ErrorCode *string        `json:"error_code"`
	StartedBy JobStarter     `json:"started_by"`
	StartedAt time.Time      `json:"started_at"`
	EndedAt   *time.Time     `json:"ended_at"`
}

// JobStarter is who started a run.
type JobStarter struct {
	Kind   string  `json:"kind"`
	UserID *string `json:"user_id"`
	Via    string  `json:"via"`
}

// JobRunLine is one log line of a run.
type JobRunLine struct {
	Seq     int            `json:"seq"`
	Level   string         `json:"level"`
	Message string         `json:"message"`
	Attrs   map[string]any `json:"attrs"`
	At      time.Time      `json:"at"`
}

// JobStart says what to start a job for; the zero value starts it as a whole.
type JobStart struct {
	// Subject narrows the run, such as to one bank connection.
	Subject string `json:"subject,omitempty"`
	// Count is the number of items the person accepted, for a job that needs
	// it.
	Count int `json:"count,omitempty"`
}

// ListJobs returns one page of jobs.
func (c *Client) ListJobs(ctx context.Context, o ListOptions) (Page[Job], error) {
	var p Page[Job]
	q := url.Values{}
	o.apply(q)
	err := c.do(ctx, request{op: opListJobs, query: q}, &p)
	return p, err
}

// GetJob returns one job.
func (c *Client) GetJob(ctx context.Context, job string) (*Job, error) {
	var j Job
	if err := c.do(ctx, request{op: opGetJob, params: map[string]string{"job": job}}, &j); err != nil {
		return nil, err
	}
	return &j, nil
}

// StartJob starts a job now and returns it.
func (c *Client) StartJob(ctx context.Context, job string, in JobStart) (*Job, error) {
	var j Job
	if err := c.do(ctx, request{op: opStartJob, params: map[string]string{"job": job}, body: in}, &j); err != nil {
		return nil, err
	}
	return &j, nil
}

// ListJobRuns returns one page of a job's runs, newest first; subject, when
// set, narrows them to one.
func (c *Client) ListJobRuns(ctx context.Context, job, subject string, o ListOptions) (Page[JobRun], error) {
	var p Page[JobRun]
	q := url.Values{}
	o.apply(q)
	setIf(q, "subject", subject)
	err := c.do(ctx, request{op: opListJobRuns, params: map[string]string{"job": job}, query: q}, &p)
	return p, err
}

// GetJobRun returns one run.
func (c *Client) GetJobRun(ctx context.Context, id string) (*JobRun, error) {
	var r JobRun
	if err := c.do(ctx, request{op: opGetJobRun, pathID: id}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// ListJobRunLines returns one page of a run's log lines.
func (c *Client) ListJobRunLines(ctx context.Context, id string, o ListOptions) (Page[JobRunLine], error) {
	var p Page[JobRunLine]
	q := url.Values{}
	o.apply(q)
	err := c.do(ctx, request{op: opListJobRunLines, pathID: id, query: q}, &p)
	return p, err
}
