package cmd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"github.com/acdtrx/wisp/cli/internal/api"
)

// runnerPath is the API path of a runner's route, each segment escaped.
func runnerPath(name string, rest ...string) string {
	segments := append([]string{name}, rest...)
	for i, s := range segments {
		segments[i] = url.PathEscape(s)
	}
	return "/api/runners/" + strings.Join(segments, "/")
}

// lastRun is a run as a list shows it.
type lastRun struct {
	Name      string  `json:"name"`
	Label     *string `json:"label"`
	State     string  `json:"state"`
	Outcome   *string `json:"outcome"`
	ExitCode  *int    `json:"exitCode"`
	StartedAt string  `json:"startedAt"`
	EndedAt   *string `json:"endedAt"`
	IP        *string `json:"ip"`
}

// howItEnded is a run's state, or for one that ended its outcome and code.
func (r lastRun) howItEnded() string {
	return endText(r.State, r.Outcome, r.ExitCode)
}

func endText(state string, outcome *string, exitCode *int) string {
	if state != "ended" || outcome == nil {
		return state
	}
	text := *outcome
	if exitCode != nil {
		text += " (" + strconv.Itoa(*exitCode) + ")"
	}
	return text
}

func runRunnersList(ctx context.Context, c *call) error {
	client, err := c.client()
	if err != nil {
		return err
	}
	var rows []struct {
		Name    string   `json:"name"`
		Image   string   `json:"image"`
		RunsOn  int      `json:"runsOn"`
		LastRun *lastRun `json:"lastRun"`
	}
	body, err := client.GetJSON(ctx, "/api/runners", nil, &rows)
	if err != nil {
		return err
	}
	if c.switches["json"] {
		printJSON(c.env.Stdout, body)
		return nil
	}
	if len(rows) == 0 {
		fmt.Fprintln(c.env.Stdout, "No runners.")
		return nil
	}
	t := newTable(c.env.Stdout, "NAME", "IMAGE", "ON", "LAST RUN")
	for _, r := range rows {
		last := "none"
		if r.LastRun != nil {
			last = r.LastRun.Name + " " + r.LastRun.howItEnded() + ", started " + timeText(r.LastRun.StartedAt)
		}
		t.row(r.Name, r.Image, strconv.Itoa(r.RunsOn), last)
	}
	return t.flush()
}

// maskedEnv is an env as the API shows it: a secret's value never.
type maskedEnv map[string]struct {
	Value  *string `json:"value"`
	Secret bool    `json:"secret"`
	IsSet  bool    `json:"isSet"`
}

type runnerFolder struct {
	Name          string `json:"name"`
	ContainerPath string `json:"containerPath"`
	Keep          bool   `json:"keep"`
}

// runnerDetail is GET /api/runners/:name.
type runnerDetail struct {
	Name           string    `json:"name"`
	Image          string    `json:"image"`
	ImageDigest    *string   `json:"imageDigest"`
	Command        []string  `json:"command"`
	Env            maskedEnv `json:"env"`
	CPULimit       *float64  `json:"cpuLimit"`
	MemoryLimitMiB *float64  `json:"memoryLimitMiB"`
	Network        struct {
		Interface *string `json:"interface"`
	} `json:"network"`
	Folders   []runnerFolder `json:"folders"`
	StopGrace int            `json:"stopGraceSeconds"`
	KeepRuns  int            `json:"keepRuns"`
	CreatedAt string         `json:"createdAt"`
	Runs      []lastRun      `json:"runs"`
}

// runRecord is GET /api/runners/:name/runs/:run.
type runRecord struct {
	Name     string  `json:"name"`
	Runner   string  `json:"runner"`
	Label    *string `json:"label"`
	State    string  `json:"state"`
	Outcome  *string `json:"outcome"`
	ExitCode *int    `json:"exitCode"`
	Error    *struct {
		Error  string `json:"error"`
		Detail string `json:"detail"`
	} `json:"error"`
	StartedAt       string            `json:"startedAt"`
	EndedAt         *string           `json:"endedAt"`
	StopRequestedAt *string           `json:"stopRequestedAt"`
	Image           string            `json:"image"`
	ImageDigest     *string           `json:"imageDigest"`
	Command         []string          `json:"command"`
	CPULimit        *float64          `json:"cpuLimit"`
	MemoryLimitMiB  *float64          `json:"memoryLimitMiB"`
	Folders         []runnerFolder    `json:"folders"`
	Env             map[string]string `json:"env"`
	Input           *struct {
		SizeBytes float64 `json:"sizeBytes"`
	} `json:"input"`
	Network struct {
		Interface *string `json:"interface"`
		MAC       *string `json:"mac"`
		IP        *string `json:"ip"`
		IP6       *string `json:"ip6"`
	} `json:"network"`
	MDNSHostname *string `json:"mdnsHostname"`
	Usage        *struct {
		CPUSeconds      float64 `json:"cpuSeconds"`
		MemoryPeakBytes float64 `json:"memoryPeakBytes"`
		OOMKills        int     `json:"oomKills"`
	} `json:"usage"`
	OutputFetchedAt *string `json:"outputFetchedAt"`
	LogSizeBytes    float64 `json:"logSizeBytes"`
}

func runRunnersShow(ctx context.Context, c *call) error {
	client, err := c.client()
	if err != nil {
		return err
	}
	if len(c.args) == 2 {
		var r runRecord
		body, err := client.GetJSON(ctx, runnerPath(c.args[0], "runs", c.args[1]), nil, &r)
		if err != nil {
			return err
		}
		if c.switches["json"] {
			printJSON(c.env.Stdout, body)
			return nil
		}
		printRun(c, &r)
		return nil
	}
	var d runnerDetail
	body, err := client.GetJSON(ctx, runnerPath(c.args[0]), nil, &d)
	if err != nil {
		return err
	}
	if c.switches["json"] {
		printJSON(c.env.Stdout, body)
		return nil
	}
	printRunner(c, &d)
	return nil
}

func limitText(v *float64, unit string) string {
	if v == nil {
		return "none"
	}
	return strconv.FormatFloat(*v, 'f', -1, 64) + " " + unit
}

func commandText(argv []string) string {
	if argv == nil {
		return "the image's own"
	}
	return shellWords(argv)
}

func printRunner(c *call, d *runnerDetail) {
	w := c.env.Stdout
	l := newLabelled(w)
	l.line("Name", d.Name)
	l.line("Image", d.Image)
	l.line("Image digest", orNone(d.ImageDigest))
	l.line("Command", commandText(d.Command))
	l.line("CPU limit", limitText(d.CPULimit, "cores"))
	l.line("Memory limit", limitText(d.MemoryLimitMiB, "MiB"))
	l.line("Bridge", orNone(d.Network.Interface))
	l.line("Stop grace", strconv.Itoa(d.StopGrace)+" s")
	l.line("Keep runs", strconv.Itoa(d.KeepRuns))
	if d.CreatedAt != "" {
		l.line("Created", timeText(d.CreatedAt))
	}
	l.flush()

	fmt.Fprintln(w, "\nEnv:")
	printMaskedEnv(c, d.Env)

	fmt.Fprintln(w, "\nFolders:")
	printFolders(c, d.Folders)

	fmt.Fprintln(w, "\nRuns:")
	if len(d.Runs) == 0 {
		fmt.Fprintln(w, "  none")
		return
	}
	t := newTable(w, "  NAME", "STATE", "ADDRESS", "STARTED", "ENDED", "LABEL")
	for _, r := range d.Runs {
		ended := "—"
		if r.EndedAt != nil {
			ended = timeText(*r.EndedAt)
		}
		t.row("  "+r.Name, r.howItEnded(), orDash(r.IP), timeText(r.StartedAt), ended, orDash(r.Label))
	}
	t.flush()
}

func printMaskedEnv(c *call, env maskedEnv) {
	w := c.env.Stdout
	if len(env) == 0 {
		fmt.Fprintln(w, "  none")
		return
	}
	keys := make([]string, 0, len(env))
	for k := range env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		e := env[k]
		switch {
		case e.Secret && e.IsSet:
			fmt.Fprintf(w, "  %s=(secret, set)\n", k)
		case e.Secret:
			fmt.Fprintf(w, "  %s=(secret, not set)\n", k)
		case e.Value != nil:
			fmt.Fprintf(w, "  %s=%s\n", k, *e.Value)
		default:
			fmt.Fprintf(w, "  %s=\n", k)
		}
	}
}

func printFolders(c *call, folders []runnerFolder) {
	w := c.env.Stdout
	if len(folders) == 0 {
		fmt.Fprintln(w, "  none")
		return
	}
	t := newTable(w, "  NAME", "PATH", "KEPT")
	for _, f := range folders {
		kept := "no: deleted when the run ends"
		if f.Keep {
			kept = "yes: the output"
		}
		t.row("  "+f.Name, f.ContainerPath, kept)
	}
	t.flush()
}

func printRun(c *call, r *runRecord) {
	w := c.env.Stdout
	l := newLabelled(w)
	l.line("Name", r.Name)
	l.line("Runner", r.Runner)
	if r.Label != nil {
		l.line("Label", *r.Label)
	}
	l.line("State", r.State)
	if r.Outcome != nil {
		l.line("Outcome", *r.Outcome)
	}
	if r.ExitCode != nil {
		l.line("Exit code", strconv.Itoa(*r.ExitCode))
	}
	if r.Error != nil {
		l.line("Error", r.Error.Error+": "+r.Error.Detail)
	}
	l.line("Started", timeText(r.StartedAt))
	if r.StopRequestedAt != nil {
		l.line("Stop asked", timeText(*r.StopRequestedAt))
	}
	if r.EndedAt != nil {
		l.line("Ended", timeText(*r.EndedAt))
	}
	l.line("Image", r.Image)
	l.line("Image digest", orNone(r.ImageDigest))
	l.line("Command", commandText(r.Command))
	l.line("CPU limit", limitText(r.CPULimit, "cores"))
	l.line("Memory limit", limitText(r.MemoryLimitMiB, "MiB"))
	var net []string
	if r.Network.Interface != nil {
		net = append(net, "bridge "+*r.Network.Interface)
	}
	for _, a := range []*string{r.Network.IP, r.Network.IP6} {
		if a != nil && *a != "" {
			net = append(net, *a)
		}
	}
	if r.Network.MAC != nil {
		net = append(net, "mac "+*r.Network.MAC)
	}
	l.line("Network", listOrNone(net))
	if r.MDNSHostname != nil {
		l.line("Local DNS", *r.MDNSHostname)
	}
	if r.Input != nil {
		l.line("Input", bytesText(r.Input.SizeBytes))
	} else {
		l.line("Input", "none")
	}
	if r.Usage != nil {
		l.line("Usage", fmt.Sprintf("%.1f s of CPU, %s of memory at most, %d killed for memory",
			r.Usage.CPUSeconds, bytesText(r.Usage.MemoryPeakBytes), r.Usage.OOMKills))
	}
	if r.OutputFetchedAt != nil {
		l.line("Output fetched", timeText(*r.OutputFetchedAt))
	}
	l.line("Log", bytesText(r.LogSizeBytes))
	l.flush()

	fmt.Fprintln(w, "\nEnv given at the start:")
	if len(r.Env) == 0 {
		fmt.Fprintln(w, "  none")
	} else {
		keys := make([]string, 0, len(r.Env))
		for k := range r.Env {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			fmt.Fprintf(w, "  %s=%s\n", k, r.Env[k])
		}
	}
	fmt.Fprintln(w, "\nFolders:")
	printFolders(c, r.Folders)
}

// The settings flags of `runners create` and `runners set` (docs/specs/CLI.md,
// A runner's settings flags) that containers do not have.
var (
	runnerFolderFlag = flagDef{Name: "folder", Value: "<name>:<container-path>[:keep]", Repeat: true,
		Usage: "A folder every run gets, empty or filled by its start, at that path in the container; keep makes it the run's output, kept when the run ends. May be repeated."}
	keepRunsFlag  = flagDef{Name: "keep-runs", Value: "<n>", Usage: "How many ended runs the Wisp keeps, with their logs and output (default 20)."}
	stopGraceFlag = flagDef{Name: "stop-grace", Value: "<seconds>", Usage: "How long a stopped run has to end by itself before it is killed (default 10)."}
)

// runnerFolders reads --folder <name>:<container-path>[:keep].
func (c *call) runnerFolders() ([]map[string]any, error) {
	var out []map[string]any
	for _, v := range c.lists["folder"] {
		parts := strings.Split(v, ":")
		if len(parts) < 2 || len(parts) > 3 || parts[0] == "" || parts[1] == "" || (len(parts) == 3 && parts[2] != "keep") {
			return nil, usagef(c.cmd.Path, "--folder takes <name>:<container-path>[:keep], not %q", v)
		}
		out = append(out, map[string]any{"name": parts[0], "containerPath": parts[1], "keep": len(parts) == 3})
	}
	return out, nil
}

// positiveInt reads a flag of a whole number of 1 or more into body[field].
func (c *call) positiveInt(name, field string, body map[string]any) error {
	v, ok := c.values[name]
	if !ok {
		return nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 {
		return usagef(c.cmd.Path, "--%s takes a whole number of 1 or more, not %q", name, v)
	}
	body[field] = n
	return nil
}

// runnerSettings reads the settings create and set share into body.
func (c *call) runnerSettings(body map[string]any) error {
	if err := c.limit("cpu", "cpuLimit", false, body); err != nil {
		return err
	}
	if err := c.limit("memory", "memoryLimitMiB", true, body); err != nil {
		return err
	}
	switch {
	case c.switches["no-command"] && c.command != nil:
		return usagef(c.cmd.Path, "--no-command and -- <command> cannot both be given")
	case c.switches["no-command"]:
		body["command"] = nil
	case c.command != nil:
		body["command"] = c.command
	}
	if err := c.positiveInt("keep-runs", "keepRuns", body); err != nil {
		return err
	}
	return c.positiveInt("stop-grace", "stopGraceSeconds", body)
}

func runRunnersCreate(ctx context.Context, c *call) error {
	name := c.args[0]
	image, ok := c.values["image"]
	if !ok {
		return usagef(c.cmd.Path, "--image is required: the image the runner runs")
	}
	body := map[string]any{"name": name, "image": image}
	if err := c.runnerSettings(body); err != nil {
		return err
	}
	seen := map[string]string{}
	env, err := c.keyValues("env", seen)
	if err != nil {
		return err
	}
	secretEnv, err := c.keyValues("secret-env", seen)
	if err != nil {
		return err
	}
	if len(env)+len(secretEnv) > 0 {
		entries := map[string]any{}
		for k, v := range env {
			entries[k] = map[string]any{"value": v}
		}
		for k, v := range secretEnv {
			entries[k] = map[string]any{"value": v, "secret": true}
		}
		body["env"] = entries
	}
	folders, err := c.runnerFolders()
	if err != nil {
		return err
	}
	if folders != nil {
		body["folders"] = folders
	}
	_, waited, err := runJobRequest(ctx, c, http.MethodPost, "/api/runners", body)
	if err != nil || !waited || c.switches["json"] {
		return err
	}
	client, err := c.client()
	if err != nil {
		return err
	}
	var d runnerDetail
	if _, err := client.GetJSON(ctx, runnerPath(name), nil, &d); err != nil {
		return err
	}
	printRunner(c, &d)
	return nil
}

// runEndedError is a run waited for that did not exit with 0: exit 1.
type runEndedError struct {
	name     string
	outcome  string
	exitCode *int
	detail   string
}

func (e *runEndedError) Error() string {
	text := "run " + e.name + " ended " + e.outcome
	if e.exitCode != nil {
		text += " with exit code " + strconv.Itoa(*e.exitCode)
	}
	if e.detail != "" {
		text += ": " + e.detail
	}
	return text
}

// runLogEvent is one event of GET …/runs/:run/logs.
type runLogEvent struct {
	Type     string   `json:"type"`
	Lines    []string `json:"lines"`
	Line     string   `json:"line"`
	Outcome  string   `json:"outcome"`
	ExitCode *int     `json:"exitCode"`
}

// followRun prints a run's log as it comes to w (all of the history, or
// the last `lines` of it), and answers once the stream has said the run
// ended. With follow false it ends after the history.
func followRun(ctx context.Context, client *api.Client, runner, run string, w func(string), lines int, follow bool) (bool, error) {
	ended := false
	err := client.Stream(ctx, runnerPath(runner, "runs", run, "logs"), nil, func(data []byte) (bool, error) {
		var e runLogEvent
		if err := json.Unmarshal(data, &e); err != nil {
			return false, fmt.Errorf("read the log stream: %w", err)
		}
		switch e.Type {
		case "history":
			from := 0
			if lines > 0 {
				from = max(len(e.Lines)-lines, 0)
			}
			for _, line := range e.Lines[from:] {
				w(line)
			}
			return !follow, nil
		case "line":
			w(e.Line)
		case "end":
			ended = true
			return true, nil
		}
		return false, nil
	})
	return ended, err
}

func runRunnersRun(ctx context.Context, c *call) error {
	name := c.args[0]
	body := map[string]any{}
	if label, ok := c.values["label"]; ok {
		body["label"] = label
	}
	env, err := c.keyValues("env", map[string]string{})
	if err != nil {
		return err
	}
	if env != nil {
		body["env"] = env
	}
	wait, follow := c.switches["wait"], c.switches["follow"]
	client, err := c.client()
	if err != nil {
		return err
	}
	answer, err := client.Send(ctx, http.MethodPost, runnerPath(name, "runs"), body)
	if err != nil {
		return err
	}
	var started struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(answer, &started); err != nil || started.Name == "" {
		return &api.NotWispError{URL: client.Base(), Reason: "its answer is not a run's name"}
	}
	if !wait && !follow {
		if c.switches["json"] {
			printJSON(c.env.Stdout, answer)
		} else {
			fmt.Fprintln(c.env.Stdout, started.Name)
		}
		return nil
	}
	logOut := c.env.Stdout
	if c.switches["json"] {
		logOut = c.env.Stderr // standard output is the record's alone
	} else {
		fmt.Fprintln(c.env.Stdout, started.Name)
	}
	out := func(string) {}
	if follow {
		out = func(s string) { fmt.Fprintln(logOut, s) }
	}
	ended, err := followRun(ctx, client, name, started.Name, out, 0, true)
	if err != nil {
		if ctx.Err() != nil {
			return fmt.Errorf("stopped waiting: the run %s goes on (\"wisp runners show %s %s\" tells how it is)", started.Name, name, started.Name)
		}
		if errors.Is(err, api.ErrStreamEnded) && !ended {
			return fmt.Errorf("the Wisp ended the log stream before the run's end: \"wisp runners logs %s %s --follow\" follows it again", name, started.Name)
		}
		return err
	}
	var r runRecord
	record, err := client.GetJSON(ctx, runnerPath(name, "runs", started.Name), nil, &r)
	if err != nil {
		return err
	}
	if c.switches["json"] {
		printJSON(c.env.Stdout, record)
	} else {
		fmt.Fprintln(c.env.Stdout)
		printRun(c, &r)
	}
	if r.Outcome != nil && *r.Outcome == "exited" && r.ExitCode != nil && *r.ExitCode == 0 {
		return nil
	}
	outcome := "unknown"
	if r.Outcome != nil {
		outcome = *r.Outcome
	}
	detail := ""
	if r.Error != nil {
		detail = r.Error.Error + ": " + r.Error.Detail
	}
	return &runEndedError{name: started.Name, outcome: outcome, exitCode: r.ExitCode, detail: detail}
}

func runRunnersLogs(ctx context.Context, c *call) error {
	lines := 100
	if v, ok := c.values["lines"]; ok {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			return usagef(c.cmd.Path, "--lines takes a whole number of 1 or more, not %q", v)
		}
		lines = n
	}
	follow := c.switches["follow"]
	client, err := c.client()
	if err != nil {
		return err
	}
	runner, run := c.args[0], c.args[1]
	out := func(s string) { fmt.Fprintln(c.env.Stdout, s) }
	ended, err := followRun(ctx, client, runner, run, out, lines, follow)
	if follow && err != nil && ctx.Err() != nil {
		return nil // interrupted: how a follow ends
	}
	if follow && errors.Is(err, api.ErrStreamEnded) && !ended {
		return fmt.Errorf("the Wisp ended the log stream before the run's end: run the command again to follow it")
	}
	return err
}
