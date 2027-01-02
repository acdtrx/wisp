package cmd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/acdtrx/wisp/cli/internal/api"
	"github.com/acdtrx/wisp/cli/internal/foldertar"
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
		State   string   `json:"state"` // a broken one's alone, with Error
		Error   string   `json:"error"` // why its record cannot be read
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
	t := newTable(c.env.Stdout, "NAME", "IMAGE", "ON", "LAST RUN", "NOTES")
	for _, r := range rows {
		if r.Error != "" {
			t.row(r.Name, "—", r.State, "—", r.Error)
			continue
		}
		last := "none"
		if r.LastRun != nil {
			last = r.LastRun.Name + " " + r.LastRun.howItEnded() + ", started " + timeText(r.LastRun.StartedAt)
		}
		t.row(r.Name, r.Image, strconv.Itoa(r.RunsOn), last, "")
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
type runFolder struct {
	runnerFolder
	FetchedAt *string `json:"fetchedAt"`
}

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
	Folders         []runFolder       `json:"folders"`
	Env             map[string]string `json:"env"`
	Input           []struct {
		Name      string  `json:"name"`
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
	LogSizeBytes float64 `json:"logSizeBytes"`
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
		t.row("  "+f.Name, f.ContainerPath, keptText(f))
	}
	t.flush()
}

// keptText is what a table says of a folder's keep.
func keptText(f runnerFolder) string {
	if f.Keep {
		return "yes: the output"
	}
	return "no: deleted when the run ends"
}

func printRunFolders(c *call, r *runRecord) {
	w := c.env.Stdout
	if len(r.Folders) == 0 {
		fmt.Fprintln(w, "  none")
		return
	}
	t := newTable(w, "  NAME", "PATH", "KEPT", "LAST FETCHED")
	for _, f := range r.Folders {
		fetched := "-"
		if f.FetchedAt != nil {
			fetched = timeText(*f.FetchedAt)
		} else if f.Keep {
			fetched = "never"
		}
		t.row("  "+f.Name, f.ContainerPath, keptText(f.runnerFolder), fetched)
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
	if r.Usage != nil {
		l.line("Usage", fmt.Sprintf("%.1f s of CPU, %s of memory at most, %d killed for memory",
			r.Usage.CPUSeconds, bytesText(r.Usage.MemoryPeakBytes), r.Usage.OOMKills))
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
	fmt.Fprintln(w, "\nInput:")
	if len(r.Input) == 0 {
		fmt.Fprintln(w, "  none")
	} else {
		t := newTable(w, "  PART", "SIZE")
		for _, p := range r.Input {
			t.row("  "+p.Name, bytesText(p.SizeBytes))
		}
		t.flush()
	}
	fmt.Fprintln(w, "\nFolders:")
	printRunFolders(c, r)
}

// The settings flags of `runners create` and `runners set` that containers
// do not have.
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

// A follow that loses its stream before the run's end (a restart of the
// Wisp ends every stream) follows it again: every followRetryEvery, until
// followReconnectFor has passed without a stream.
var (
	followRetryEvery   = time.Second
	followReconnectFor = 2 * time.Minute
)

// historyKept is how many printed lines a follow keeps, to find where it
// was in the history a new stream sends: the Wisp sends its last 500.
const historyKept = 500

// newLines is what of history follows the lines printed already: after the
// longest start of history that ends what was printed. With nothing in
// common, all of it is new.
func newLines(printed, history []string) []string {
	for j := min(len(history), len(printed)); j > 0; j-- {
		match := true
		for i := 0; i < j; i++ {
			if history[i] != printed[len(printed)-j+i] {
				match = false
				break
			}
		}
		if match {
			return history[j:]
		}
	}
	return history
}

// followRun prints a run's log as it comes to w (all of the history, or
// the last `lines` of it), and answers once the stream has said the run
// ended. With follow false it ends after the history. A stream lost before
// the end is opened again, notice saying so, and goes on from the line it
// had reached.
func followRun(ctx context.Context, client *api.Client, runner, run string, w func(string), notice func(string), lines int, follow bool) (bool, error) {
	var printed []string
	out := func(line string) {
		w(line)
		printed = append(printed, line)
		if len(printed) > 2*historyKept {
			printed = append([]string(nil), printed[len(printed)-historyKept:]...)
		}
	}
	first := true
	lostAt := time.Time{}
	for {
		ended := false
		err := client.Stream(ctx, runnerPath(runner, "runs", run, "logs"), nil, func(data []byte) (bool, error) {
			var e runLogEvent
			if err := json.Unmarshal(data, &e); err != nil {
				return false, fmt.Errorf("read the log stream: %w", err)
			}
			switch e.Type {
			case "history":
				history := e.Lines
				if first && lines > 0 {
					history = history[max(len(history)-lines, 0):]
				} else if !first {
					history = newLines(printed, history)
				}
				first = false
				lostAt = time.Time{}
				for _, line := range history {
					out(line)
				}
				return !follow, nil
			case "line":
				out(e.Line)
			case "end":
				ended = true
				return true, nil
			}
			return false, nil
		})
		var refused *api.Error
		if ended || !follow || err == nil || ctx.Err() != nil || errors.As(err, &refused) {
			return ended, err
		}
		if lostAt.IsZero() {
			lostAt = time.Now()
			notice("the Wisp ended the log stream before the run's end: following it again")
		} else if time.Since(lostAt) > followReconnectFor {
			return false, err
		}
		select {
		case <-ctx.Done():
			return false, ctx.Err()
		case <-time.After(followRetryEvery):
		}
	}
}

// runInput reads --folder <name>=<path> and --file <folder>/<path>=<file>
// into the start's file parts, in the order the flags were given: a folder
// here is sent as the archive of its content, a file or standard input (-)
// as it is. A folder that cannot be sent whole is refused here, before
// anything is sent.
func (c *call) runInput() ([]api.Part, error) {
	var parts []api.Part
	stdin := false
	for _, given := range c.repeated {
		if given.flag != "folder" && given.flag != "file" {
			continue
		}
		takes := map[string]string{"folder": "<name>=<path>", "file": "<folder>/<path>=<file>"}[given.flag]
		name, path, ok := strings.Cut(given.value, "=")
		folder, rel, inFolder := strings.Cut(name, "/")
		if !ok || folder == "" || path == "" || inFolder != (given.flag == "file") || inFolder && rel == "" {
			return nil, usagef(c.cmd.Path, "--%s takes %s, not %q", given.flag, takes, given.value)
		}
		if path == "-" {
			if stdin {
				return nil, usagef(c.cmd.Path, "standard input (-) is given twice: one flag of a command can read it")
			}
			stdin = true
			parts = append(parts, api.Part{Name: name, FileName: "stdin", Write: c.copyStdin})
			continue
		}
		info, err := os.Stat(path)
		if err != nil {
			return nil, usagef(c.cmd.Path, "%s", err)
		}
		if !info.IsDir() {
			parts = append(parts, api.Part{Name: name, FileName: filepath.Base(path), Write: c.copyFile(path)})
			continue
		}
		if given.flag == "file" {
			return nil, usagef(c.cmd.Path, "%s is a folder: --folder sends one", path)
		}
		write, err := c.folderArchive(path)
		if err != nil {
			return nil, fmt.Errorf("nothing sent: %w", err)
		}
		parts = append(parts, api.Part{Name: name, FileName: name + ".tar.gz", Write: write})
	}
	return parts, nil
}

// folderArchive is a part's writer for the folder at path: its content as a
// .tar.gz, made as it is sent.
func (c *call) folderArchive(path string) (func(context.Context, io.Writer) error, error) {
	fsys := os.DirFS(path)
	entries, err := foldertar.List(fsys)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return func(ctx context.Context, w io.Writer) error {
		err := foldertar.Write(w, fsys, entries, func(rel string) io.Reader {
			return c.fileSource(ctx, filepath.Join(path, filepath.FromSlash(rel)))
		})
		if err != nil {
			return fmt.Errorf("send %s: %w", path, err)
		}
		return nil
	}, nil
}

func runRunnersRun(ctx context.Context, c *call) error {
	name := c.args[0]
	body := map[string]any{}
	label, hasLabel := c.values["label"]
	if hasLabel {
		body["label"] = label
	}
	env, err := c.keyValues("env", map[string]string{})
	if err != nil {
		return err
	}
	if env != nil {
		body["env"] = env
	}
	parts, err := c.runInput()
	if err != nil {
		return err
	}
	wait, follow := c.switches["wait"], c.switches["follow"]
	client, err := c.client()
	if err != nil {
		return err
	}
	var answer []byte
	if len(parts) == 0 {
		answer, err = client.Send(ctx, http.MethodPost, runnerPath(name, "runs"), body)
	} else {
		var fields []api.Field
		if hasLabel {
			fields = append(fields, api.Field{Name: "label", Value: label})
		}
		if env != nil {
			text, _ := json.Marshal(env) // a map of strings always encodes
			fields = append(fields, api.Field{Name: "env", Value: string(text)})
		}
		answer, err = client.UploadParts(ctx, runnerPath(name, "runs"), fields, parts)
	}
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
	notice := func(s string) { fmt.Fprintln(c.env.Stderr, s) }
	ended, err := followRun(ctx, client, name, started.Name, out, notice, 0, true)
	if err != nil {
		if ctx.Err() != nil {
			return fmt.Errorf("stopped waiting: the run %s goes on (\"wisp runners show %s %s\" tells how it is)", started.Name, name, started.Name)
		}
		if !ended {
			return fmt.Errorf("lost the log stream before the run's end (%w): \"wisp runners show %s %s\" tells how it is", err, name, started.Name)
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
	notice := func(s string) { fmt.Fprintln(c.env.Stderr, s) }
	ended, err := followRun(ctx, client, runner, run, out, notice, lines, follow)
	if follow && err != nil && ctx.Err() != nil {
		return nil // interrupted: how a follow ends
	}
	if follow && err != nil && !ended {
		return fmt.Errorf("lost the log stream before the run's end: %w", err)
	}
	return err
}

func runRunnersOutput(ctx context.Context, c *call) error {
	runner, run, what := c.args[0], c.args[1], c.args[2]
	segments := strings.Split(what, "/")
	for _, s := range segments {
		if s == "" || s == "." || s == ".." {
			return usagef(c.cmd.Path, "%q is not <folder> or <folder>/<path>", what)
		}
	}
	to, ok := c.values["to"]
	if !ok {
		to = segments[len(segments)-1]
		if len(segments) == 1 {
			to = runner + "-" + run + "-" + what + ".tar.gz"
		}
	}
	client, err := c.client()
	if err != nil {
		return err
	}
	path := runnerPath(runner, append([]string{"runs", run, "output"}, segments...)...)
	if to == "-" {
		_, err := client.Download(ctx, path, c.env.Stdout)
		return err
	}
	if info, err := os.Stat(to); err == nil && !info.Mode().IsRegular() {
		// A device or a pipe (/dev/null, a FIFO) is written as it is.
		f, err := os.OpenFile(to, os.O_WRONLY, 0)
		if err != nil {
			return fmt.Errorf("nothing fetched: %w", err)
		}
		defer f.Close()
		_, err = client.Download(ctx, path, f)
		return err
	}
	// Written beside the file, then put in its place: a fetch that fails
	// leaves no half of one, and an earlier file as it was.
	dir := filepath.Dir(to)
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(to)+".*")
	if err != nil {
		return fmt.Errorf("nothing fetched: %w", err)
	}
	n, err := client.Download(ctx, path, tmp)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), to)
	}
	if err != nil {
		os.Remove(tmp.Name())
		return err
	}
	fmt.Fprintf(c.env.Stdout, "Saved %s of %s to %s (%s).\n", what, run, to, bytesText(float64(n)))
	return nil
}

func runRunnersStop(ctx context.Context, c *call) error {
	runner, run := c.args[0], c.args[1]
	client, err := c.client()
	if err != nil {
		return err
	}
	action := "stop"
	if c.switches["kill"] {
		action = "kill"
	}
	if _, err := client.Send(ctx, http.MethodPost, runnerPath(runner, "runs", run, action), nil); err != nil {
		return err
	}
	if action == "kill" {
		fmt.Fprintf(c.env.Stdout, "Killed %s: \"wisp runners show %s %s\" says when it has ended.\n", run, runner, run)
	} else {
		fmt.Fprintf(c.env.Stdout, "Asked %s to stop: \"wisp runners show %s %s\" says when it has ended.\n", run, runner, run)
	}
	return nil
}

// runnerFolderChanges is `runners set`'s --folder and --unset-folder over
// the runner's folders: a name it has is replaced, a new one added, an
// unset one removed. Nil when the line changes no folder.
func (c *call) runnerFolderChanges(ctx context.Context, client *api.Client, name string) ([]map[string]any, error) {
	added, err := c.runnerFolders()
	if err != nil {
		return nil, err
	}
	unset := c.lists["unset-folder"]
	if added == nil && len(unset) == 0 {
		return nil, nil
	}
	for _, u := range unset {
		for _, a := range added {
			if a["name"] == u {
				return nil, usagef(c.cmd.Path, "folder %s is given twice (--folder and --unset-folder)", u)
			}
		}
	}
	var d runnerDetail
	if _, err := client.GetJSON(ctx, runnerPath(name), nil, &d); err != nil {
		return nil, err
	}
	out := []map[string]any{}
	has := map[string]bool{}
	for _, f := range d.Folders {
		has[f.Name] = true
	}
	for _, u := range unset {
		if !has[u] {
			return nil, fmt.Errorf("nothing changed: %s has no folder %q", name, u)
		}
	}
	replaced := map[string]bool{}
	for _, f := range d.Folders {
		kept := true
		for _, u := range unset {
			if u == f.Name {
				kept = false
			}
		}
		for _, a := range added {
			if a["name"] == f.Name {
				out = append(out, a)
				replaced[f.Name] = true
				kept = false
			}
		}
		if kept {
			out = append(out, map[string]any{"name": f.Name, "containerPath": f.ContainerPath, "keep": f.Keep})
		}
	}
	for _, a := range added {
		if !replaced[a["name"].(string)] {
			out = append(out, a)
		}
	}
	return out, nil
}

func runRunnersSet(ctx context.Context, c *call) error {
	name := c.args[0]
	body := map[string]any{}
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
	envPatch := map[string]any{}
	for k, v := range env {
		envPatch[k] = map[string]any{"value": v}
	}
	for k, v := range secretEnv {
		envPatch[k] = map[string]any{"value": v, "secret": true}
	}
	for _, k := range c.lists["unset-env"] {
		if other, dup := seen[k]; dup {
			return usagef(c.cmd.Path, "%s is given twice (--%s and --unset-env)", k, other)
		}
		if k == "" || strings.Contains(k, "=") {
			return usagef(c.cmd.Path, "--unset-env takes a KEY alone, not %q", k)
		}
		seen[k] = "unset-env"
		envPatch[k] = nil
	}
	if len(envPatch) > 0 {
		body["envPatch"] = envPatch
	}
	if _, err := c.runnerFolders(); err != nil {
		return err
	}
	if len(body) == 0 && len(c.lists["folder"]) == 0 && len(c.lists["unset-folder"]) == 0 {
		return usagef(c.cmd.Path, "nothing to change: give a setting's flag")
	}
	client, err := c.client()
	if err != nil {
		return err
	}
	folders, err := c.runnerFolderChanges(ctx, client, name)
	if err != nil {
		return err
	}
	if folders != nil {
		body["folders"] = folders
	}
	if _, err := client.Send(ctx, http.MethodPatch, runnerPath(name), body); err != nil {
		return err
	}
	fmt.Fprintf(c.env.Stdout, "Saved the settings of %s: the next run starts with them, and a run that is on keeps its own.\n", name)
	return nil
}

func runRunnersUpdate(ctx context.Context, c *call) error {
	name := c.args[0]
	body := map[string]any{}
	if image, ok := c.values["image"]; ok {
		body["image"] = image
	}
	result, waited, err := runJobRequest(ctx, c, http.MethodPost, runnerPath(name, "image-update"), body)
	if err != nil || !waited || c.switches["json"] {
		return err
	}
	var r struct {
		Image       string  `json:"image"`
		ImageDigest *string `json:"imageDigest"`
	}
	if err := json.Unmarshal(result, &r); err != nil {
		return fmt.Errorf("read the job's result: %w", err)
	}
	fmt.Fprintf(c.env.Stdout, "%s is on %s (%s). The next run starts from it; a run that is on keeps its own.\n", name, r.Image, orNone(r.ImageDigest))
	return nil
}
