package cmd

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const helloRunner = `{"name":"hello","image":"docker.io/library/busybox:latest","imageDigest":"sha256:abc","command":["sh","-c","echo hi; exit 3"],
"env":{"MODE":{"value":"fast"},"TOKEN":{"value":null,"secret":true,"isSet":true}},"cpuLimit":null,"memoryLimitMiB":64,
"network":{"interface":"br0"},"folders":[{"name":"output","containerPath":"/output","keep":true}],"stopGraceSeconds":10,"keepRuns":20,
"createdAt":"2026-12-21T10:00:00.000Z","runs":[{"name":"brave-otter","label":null,"state":"ended","outcome":"exited","exitCode":3,
"startedAt":"2026-12-21T10:01:00.000Z","endedAt":"2026-12-21T10:01:01.000Z","ip":"10.0.0.5"}]}`

func runRecordJSON(outcome string, exitCode string) string {
	return `{"name":"brave-otter","runner":"hello","label":"x","state":"ended","outcome":"` + outcome + `","exitCode":` + exitCode + `,"error":null,
"startedAt":"2026-12-21T10:01:00.000Z","endedAt":"2026-12-21T10:01:01.000Z","stopRequestedAt":null,"image":"docker.io/library/busybox:latest",
"imageDigest":"sha256:abc","command":null,"cpuLimit":null,"memoryLimitMiB":null,"folders":[{"name":"output","containerPath":"/output","keep":true,"fetchedAt":null},{"name":"spec","containerPath":"/spec","keep":false,"fetchedAt":null}],"env":{"A":"b"},"input":[{"name":"seed","sizeBytes":2048},{"name":"spec","sizeBytes":12}],
"network":{"interface":"br0","mac":"0a:00:00:00:00:01","ip":"10.0.0.5","ip6":null},"mdnsHostname":null,
"usage":{"cpuSeconds":0.01,"memoryPeakBytes":1048576,"oomKills":0},"logSizeBytes":3}`
}

func TestABrokenRunnerIsListedWithItsReason(t *testing.T) {
	f, r := readWisp(t)
	f.routes["GET /api/runners"] = func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`[{"name":"damaged","type":"runner","state":"broken","error":"not valid JSON: line 3 column 5"},` +
			`{"name":"bench","type":"runner","image":"localhost/bench:12","iconId":null,"runsOn":2,"lastRun":null}]`))
	}
	r.do("runners", "list").wantCode(0)
	out := r.stdout.String()
	if line(out, "damaged", "broken", "—", "not valid JSON: line 3 column 5") == "" || line(out, "bench", "localhost/bench:12", "2", "none") == "" {
		t.Fatalf("table:\n%s", out)
	}
}

func TestRunnersCreateSendsOneJobAndPrintsTheRunner(t *testing.T) {
	a, r := newAgentWisp(t)
	a.startsJob("POST /api/runners", "Create hello")
	jobRoute(a.fakeWisp, `{"step":"pulling","detail":"busybox"}`, `{"step":"done","result":{"name":"hello"}}`)
	a.routes["GET /api/runners/hello"] = func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(strings.ReplaceAll(helloRunner, "\n", "")))
	}
	r.do("runners", "create", "hello", "--image", "busybox", "--env", "MODE=fast", "--secret-env", "TOKEN=s3cret", "--memory", "64",
		"--folder", "spec:/spec", "--folder", "output:/output:keep", "--keep-runs", "5", "--stop-grace", "30", "--", "sh", "-c", "echo hi; exit 3").wantCode(0)
	want := `{"command":["sh","-c","echo hi; exit 3"],"env":{"MODE":{"value":"fast"},"TOKEN":{"secret":true,"value":"s3cret"}},` +
		`"folders":[{"containerPath":"/spec","keep":false,"name":"spec"},{"containerPath":"/output","keep":true,"name":"output"}],` +
		`"image":"busybox","keepRuns":5,"memoryLimitMiB":64,"name":"hello","stopGraceSeconds":30}`
	if got := asJSON(a.body(t, "POST /api/runners")); got != want {
		t.Fatalf("body %s\nwant %s", got, want)
	}
	out := r.stdout.String()
	for _, want := range []string{"sha256:abc", "TOKEN=(secret, set)", "MODE=fast", "/output", "brave-otter", "exited (3)"} {
		if !strings.Contains(out, want) {
			t.Errorf("the runner lacks %q:\n%s", want, out)
		}
	}
	if strings.Contains(out+r.stderr.String(), "s3cret") {
		t.Error("the secret value was printed")
	}
}

func TestAWrongRunnersLineExits2AndSendsNothing(t *testing.T) {
	a, r := newAgentWisp(t)
	for _, args := range [][]string{
		{"runners", "create", "hello"},
		{"runners", "create", "hello", "--image", "busybox", "--folder", "spec"},
		{"runners", "create", "hello", "--image", "busybox", "--folder", "spec:/spec:kept"},
		{"runners", "create", "hello", "--image", "busybox", "--keep-runs", "0"},
		{"runners", "run"},
		{"runners", "run", "hello", "--env", "NOEQUALS"},
		{"runners", "logs", "hello"},
	} {
		before := a.requestCount()
		r.do(args...).wantCode(2)
		if a.requestCount() != before {
			t.Errorf("%v sent a request", args)
		}
	}
}

func TestRunnersRunPrintsTheRunsNameAndEnds(t *testing.T) {
	a, r := newAgentWisp(t)
	a.routes["POST /api/runners/hello/runs"] = func(w http.ResponseWriter, req *http.Request) {
		a.record("POST /api/runners/hello/runs", req)
		writeJSON(w, 201, map[string]string{"name": "brave-otter"})
	}
	r.do("runners", "run", "hello", "--label", "nightly", "--env", "A=b").wantCode(0)
	if r.stdout.String() != "brave-otter\n" {
		t.Fatalf("stdout %q", r.stdout.String())
	}
	if got := asJSON(a.body(t, "POST /api/runners/hello/runs")); got != `{"env":{"A":"b"},"label":"nightly"}` {
		t.Fatalf("body %s", got)
	}
}

func TestRunnersRunFollowPrintsTheLogThenTheRecordAndExitsByTheExitCode(t *testing.T) {
	for _, tc := range []struct {
		outcome, code string
		exit          int
	}{{"exited", "3", 1}, {"exited", "0", 0}, {"killed", "137", 1}, {"failed", "null", 1}} {
		a, r := newAgentWisp(t)
		a.routes["POST /api/runners/hello/runs"] = func(w http.ResponseWriter, _ *http.Request) {
			writeJSON(w, 201, map[string]string{"name": "brave-otter"})
		}
		a.routes["GET /api/runners/hello/runs/brave-otter/logs"] = func(w http.ResponseWriter, req *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			sseWrite(w, `{"type":"history","lines":[]}`, `{"type":"line","line":"hi"}`,
				`{"type":"end","outcome":"`+tc.outcome+`","exitCode":`+tc.code+`}`)
			<-req.Context().Done()
		}
		a.routes["GET /api/runners/hello/runs/brave-otter"] = func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(strings.ReplaceAll(runRecordJSON(tc.outcome, tc.code), "\n", "")))
		}
		r.do("runners", "run", "hello", "--follow").wantCode(tc.exit)
		out := r.stdout.String()
		if !strings.HasPrefix(out, "brave-otter\nhi\n") || !strings.Contains(out, "sha256:abc") {
			t.Fatalf("%s %s: stdout %q", tc.outcome, tc.code, out)
		}
		if tc.exit == 1 && !strings.Contains(r.stderr.String(), "ended "+tc.outcome) {
			t.Errorf("stderr %q", r.stderr.String())
		}
		r.do("runners", "run", "hello", "--wait", "--json").wantCode(tc.exit)
		if !strings.HasPrefix(r.stdout.String(), `{"name":"brave-otter","runner":"hello"`) || strings.Contains(r.stdout.String(), "\nhi\n") {
			t.Fatalf("--wait --json prints the record alone: %q", r.stdout.String())
		}
	}
}

func TestRunnersShowAndLogs(t *testing.T) {
	f, r := readWisp(t)
	f.routes["GET /api/runners/hello/runs/brave-otter"] = func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(strings.ReplaceAll(runRecordJSON("exited", "3"), "\n", "")))
	}
	r.do("runners", "show", "hello", "brave-otter").wantCode(0)
	for _, want := range []string{"Exit code", "3", "sha256:abc", "10.0.0.5", "A=b", "1.0 MiB", "seed", "2.0 KiB", "LAST FETCHED", "never"} {
		if !strings.Contains(r.stdout.String(), want) {
			t.Errorf("the run lacks %q:\n%s", want, r.stdout.String())
		}
	}
	f.routes["GET /api/runners/hello/runs/brave-otter/logs"] = func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		sseWrite(w, `{"type":"history","lines":["one","two","three"]}`)
		sseWrite(w, `{"type":"line","line":"four"}`, `{"type":"end","outcome":"exited","exitCode":0}`)
		<-req.Context().Done()
	}
	r.do("runners", "logs", "hello", "brave-otter", "--lines", "2").wantCode(0)
	if r.stdout.String() != "two\nthree\n" {
		t.Fatalf("stdout %q", r.stdout.String())
	}
	r.do("runners", "logs", "hello", "brave-otter", "--follow").wantCode(0)
	if r.stdout.String() != "one\ntwo\nthree\nfour\n" {
		t.Fatalf("--follow stdout %q", r.stdout.String())
	}
}

// sentPart is one part of a start as the stand-in Wisp got it: a text part's
// or a file's content, or the names in the archive a file part is.
type sentPart struct {
	name, content string
	file          bool
	entries       []string
}

// takesStarts makes the stand-in Wisp take a runner's multipart starts, and
// answers what the last one sent.
func takesStarts(a *agentWisp, runner string) func() []sentPart {
	var sent []sentPart
	a.routes["POST /api/runners/"+runner+"/runs"] = func(w http.ResponseWriter, req *http.Request) {
		sent = nil
		mr, err := req.MultipartReader()
		if err != nil {
			refuse(w, 400, "NOT_MULTIPART", err.Error())
			return
		}
		for {
			p, err := mr.NextPart()
			if err != nil {
				break
			}
			body, _ := io.ReadAll(p)
			part := sentPart{name: p.FormName(), content: string(body), file: p.FileName() != ""}
			if gz, err := gzip.NewReader(bytes.NewReader(body)); err == nil {
				for tr := tar.NewReader(gz); ; {
					h, err := tr.Next()
					if err != nil {
						break
					}
					part.entries = append(part.entries, h.Name)
				}
				sort.Strings(part.entries)
			}
			sent = append(sent, part)
		}
		writeJSON(w, 201, map[string]string{"name": "brave-otter"})
	}
	return func() []sentPart { return sent }
}

func TestRunnersRunSendsLabelEnvThenAPartPerFolder(t *testing.T) {
	a, r := newAgentWisp(t)
	sent := takesStarts(a, "build")
	spec := t.TempDir()
	os.WriteFile(filepath.Join(spec, "run.json"), []byte("{}"), 0o644)
	os.Mkdir(filepath.Join(spec, "empty"), 0o755)
	archive := filepath.Join(t.TempDir(), "seed.tar.gz")
	os.WriteFile(archive, []byte("SENT AS IT IS"), 0o644)
	r.do("runners", "run", "build", "--folder", "spec="+spec, "--folder", "seed="+archive, "--label", "x", "--env", "A=b").wantCode(0)
	got := sent()
	if len(got) != 4 || got[0].name != "label" || got[0].content != "x" || got[0].file || got[1].name != "env" || got[1].content != `{"A":"b"}` {
		t.Fatalf("parts %+v", got)
	}
	if !got[2].file || got[2].name != "spec" || strings.Join(got[2].entries, " ") != "empty/ run.json" {
		t.Fatalf("the folder's part %+v", got[2])
	}
	if !got[3].file || got[3].name != "seed" || got[3].content != "SENT AS IT IS" {
		t.Fatalf("the archive's part %+v", got[3])
	}
	if r.stdout.String() != "brave-otter\n" {
		t.Fatalf("stdout %q", r.stdout.String())
	}

	r.stdin = "FROM STDIN"
	r.do("runners", "run", "build", "--folder", "seed=-").wantCode(0)
	if got := sent(); len(got) != 1 || got[0].name != "seed" || !got[0].file || got[0].content != "FROM STDIN" {
		t.Fatalf("standard input's part %+v", got)
	}
}

func TestRunnersRunSendsFilesAndFoldersInTheOrderGiven(t *testing.T) {
	a, r := newAgentWisp(t)
	sent := takesStarts(a, "bench")
	dir := t.TempDir()
	file := filepath.Join(t.TempDir(), "mine.json")
	os.WriteFile(file, []byte("{}"), 0o644)
	r.stdin = "FROM STDIN"
	r.do("runners", "run", "bench", "--file", "spec/a=b="+file, "--file", "spec/deep/run.json="+file, "--folder", "spec="+dir, "--file=spec/x=-").wantCode(2)
	r.do("runners", "run", "bench", "--file", "spec/deep/run.json="+file, "--folder", "spec="+dir, "--file=spec/x=-").wantCode(0)
	var got []string
	for _, p := range sent() {
		got = append(got, p.name)
	}
	if strings.Join(got, " ") != "spec/deep/run.json spec spec/x" {
		t.Fatalf("parts %q", got)
	}
	if p := sent(); p[0].content != "{}" || p[2].content != "FROM STDIN" || !p[0].file || !p[2].file {
		t.Fatalf("contents %+v", p)
	}
}

func TestAWrongRunInputExits2AndSendsNothing(t *testing.T) {
	a, r := newAgentWisp(t)
	dir := t.TempDir()
	for _, args := range [][]string{
		{"--folder", "spec"},
		{"--folder", "=" + dir},
		{"--folder", "spec="},
		{"--folder", "spec=" + filepath.Join(dir, "none")},
		{"--folder", "a=-", "--folder", "b=-"},
		{"--folder", "spec/x=" + dir},
		{"--file", "spec=" + dir},
		{"--file", "spec/=" + dir},
		{"--file", "/x=" + dir},
		{"--file", "spec/x=" + dir},
		{"--file", "spec/x=-", "--folder", "a=-"},
		{"--input", "x.tar.gz"},
	} {
		before := a.requestCount()
		r.do(append([]string{"runners", "run", "build"}, args...)...).wantCode(2)
		if a.requestCount() != before {
			t.Errorf("%v sent a request", args)
		}
	}
	if !strings.Contains(r.stderr.String(), "unknown flag --input") {
		t.Errorf("stderr %q", r.stderr.String())
	}
}

func TestRunnersOutputSavesTheArchiveOrWritesItToStandardOutput(t *testing.T) {
	a, r := newAgentWisp(t)
	a.routes["GET /api/runners/build/runs/brave-otter/output/output"] = func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/gzip")
		w.Write([]byte("ARCHIVE"))
	}
	a.routes["GET /api/runners/build/runs/eager-fox/output/output"] = func(w http.ResponseWriter, _ *http.Request) {
		refuse(w, 409, "RUNNER_RUN_STILL_ON", "Run eager-fox has not ended")
	}
	dir := t.TempDir()
	to := filepath.Join(dir, "out.tar.gz")
	r.do("runners", "output", "build", "brave-otter", "output", "--to", to).wantCode(0)
	if got, _ := os.ReadFile(to); string(got) != "ARCHIVE" {
		t.Fatalf("saved %q", got)
	}
	r.do("runners", "output", "build", "brave-otter", "output", "--to", "-").wantCode(0)
	if r.stdout.String() != "ARCHIVE" {
		t.Fatalf("stdout %q", r.stdout.String())
	}
	other := filepath.Join(dir, "still-on.tar.gz")
	r.do("runners", "output", "build", "eager-fox", "output", "--to", other).wantCode(1)
	if !strings.Contains(r.stderr.String(), "RUNNER_RUN_STILL_ON") {
		t.Errorf("stderr %q", r.stderr.String())
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Errorf("a refused fetch left a file: %v", entries)
	}
	t.Chdir(dir)
	r.do("runners", "output", "build", "brave-otter", "output").wantCode(0)
	if got, _ := os.ReadFile("build-brave-otter-output.tar.gz"); string(got) != "ARCHIVE" {
		t.Errorf("saved %q under the folder's own name", got)
	}
	r.do("runners", "output", "build", "brave-otter").wantCode(2)
}

func TestRunnersOutputSavesOneFileUnderItsOwnName(t *testing.T) {
	a, r := newAgentWisp(t)
	a.routes["GET /api/runners/bench/runs/brave-otter/output/record/a b/run#1.json"] = func(w http.ResponseWriter, _ *http.Request) {
		w.Write([]byte("{}"))
	}
	t.Chdir(t.TempDir())
	r.do("runners", "output", "bench", "brave-otter", "record/a b/run#1.json").wantCode(0)
	if got, _ := os.ReadFile("run#1.json"); string(got) != "{}" {
		t.Fatalf("saved %q", got)
	}
	r.do("runners", "output", "bench", "brave-otter", "record/a b/run#1.json", "--to", "-").wantCode(0)
	if r.stdout.String() != "{}" {
		t.Fatalf("stdout %q", r.stdout.String())
	}
	before := a.requestCount()
	for _, what := range []string{"record/", "/record", "record/../x", "..", "."} {
		r.do("runners", "output", "bench", "brave-otter", what).wantCode(2)
	}
	if a.requestCount() != before {
		t.Error("a path that names no file sent a request")
	}
}

func TestAFollowLostBeforeTheEndFollowsAgainFromWhereItWas(t *testing.T) {
	retry := followRetryEvery
	followRetryEvery = 10 * time.Millisecond
	t.Cleanup(func() { followRetryEvery = retry })
	f, r := readWisp(t)
	var streams atomic.Int32
	f.routes["GET /api/runners/build/runs/brave-otter/logs"] = func(w http.ResponseWriter, req *http.Request) {
		n := streams.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		switch n {
		case 1:
			sseWrite(w, `{"type":"history","lines":["one"]}`, `{"type":"line","line":"two"}`)
			// The Wisp restarts: the stream ends with no end.
		case 2:
			panic(http.ErrAbortHandler) // the Wisp is down: the connection drops with no answer
		default:
			sseWrite(w, `{"type":"history","lines":["one","two","three"]}`, `{"type":"line","line":"four"}`,
				`{"type":"end","outcome":"exited","exitCode":0}`)
			<-req.Context().Done()
		}
	}
	r.do("runners", "logs", "build", "brave-otter", "--follow").wantCode(0)
	if r.stdout.String() != "one\ntwo\nthree\nfour\n" || streams.Load() != 3 {
		t.Fatalf("%d streams, stdout %q", streams.Load(), r.stdout.String())
	}
	if !strings.Contains(r.stderr.String(), "following it again") {
		t.Errorf("stderr %q", r.stderr.String())
	}
}

func TestNewLinesAreWhatFollowsThePrintedOnes(t *testing.T) {
	for _, tc := range []struct{ printed, history, want []string }{
		{nil, []string{"a", "b"}, []string{"a", "b"}},
		{[]string{"a", "b"}, []string{"a", "b", "c"}, []string{"c"}},
		{[]string{"x", "a", "b"}, []string{"b", "c"}, []string{"c"}},
		{[]string{"a", "b"}, []string{"a", "b"}, []string{}},
		{[]string{"a"}, []string{"c", "d"}, []string{"c", "d"}},
	} {
		got := newLines(tc.printed, tc.history)
		if strings.Join(got, ",") != strings.Join(tc.want, ",") {
			t.Errorf("newLines(%v, %v) = %v, want %v", tc.printed, tc.history, got, tc.want)
		}
	}
}

func TestRunnersStopAndKill(t *testing.T) {
	a, r := newAgentWisp(t)
	a.answers("POST /api/runners/build/runs/brave-otter/stop", 204)
	a.answers("POST /api/runners/build/runs/brave-otter/kill", 204)
	a.routes["POST /api/runners/build/runs/old-fox/stop"] = func(w http.ResponseWriter, _ *http.Request) {
		refuse(w, 409, "RUNNER_RUN_NOT_ON", `Run "old-fox" of "build" has ended`)
	}
	r.do("runners", "stop", "build", "brave-otter").wantCode(0)
	if !strings.HasPrefix(r.stdout.String(), "Asked brave-otter to stop") {
		t.Fatalf("stdout %q", r.stdout.String())
	}
	r.do("runners", "stop", "build", "brave-otter", "--kill").wantCode(0)
	if !strings.HasPrefix(r.stdout.String(), "Killed brave-otter") {
		t.Fatalf("stdout %q", r.stdout.String())
	}
	r.do("runners", "stop", "build", "old-fox").wantCode(1)
	if !strings.Contains(r.stderr.String(), "RUNNER_RUN_NOT_ON") {
		t.Fatalf("stderr %q", r.stderr.String())
	}
}

func TestRunnersSetSendsOnePatchWithTheFoldersMerged(t *testing.T) {
	a, r := newAgentWisp(t)
	a.routes["GET /api/runners/hello"] = func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"name":"hello","image":"x","folders":[{"name":"spec","containerPath":"/spec","keep":false},{"name":"output","containerPath":"/output","keep":true}],"runs":[]}`))
	}
	a.answers("PATCH /api/runners/hello", 204)
	r.do("runners", "set", "hello", "--keep-runs", "5", "--env", "A=b", "--unset-env", "OLD", "--folder", "output:/out:keep", "--folder", "cache:/cache", "--unset-folder", "spec").wantCode(0)
	want := `{"envPatch":{"A":{"value":"b"},"OLD":null},"folders":[{"containerPath":"/out","keep":true,"name":"output"},{"containerPath":"/cache","keep":false,"name":"cache"}],"keepRuns":5}`
	if got := asJSON(a.body(t, "PATCH /api/runners/hello")); got != want {
		t.Fatalf("body %s\nwant %s", got, want)
	}
	r.do("runners", "set", "hello", "--memory", "none").wantCode(0)
	if got := asJSON(a.body(t, "PATCH /api/runners/hello")); got != `{"memoryLimitMiB":null}` {
		t.Fatalf("body %s", got)
	}
	before := a.requestCount()
	r.do("runners", "set", "hello").wantCode(2)
	r.do("runners", "set", "hello", "--image", "busybox").wantCode(2)
	if a.requestCount() != before {
		t.Error("a wrong line sent a request")
	}
	r.do("runners", "set", "hello", "--unset-folder", "nope").wantCode(1)
}

func TestRunnersUpdateIsOneJob(t *testing.T) {
	a, r := newAgentWisp(t)
	a.startsJob("POST /api/runners/hello/image-update", "Update image of hello")
	jobRoute(a.fakeWisp, `{"step":"pulling","detail":"docker.io/library/busybox:1.38"}`,
		`{"step":"done","result":{"name":"hello","image":"docker.io/library/busybox:1.38","imageDigest":"sha256:new"}}`)
	r.do("runners", "update", "hello", "--image", "busybox:1.38").wantCode(0)
	if got := asJSON(a.body(t, "POST /api/runners/hello/image-update")); got != `{"image":"busybox:1.38"}` {
		t.Fatalf("body %s", got)
	}
	if !strings.Contains(r.stdout.String(), "sha256:new") {
		t.Fatalf("stdout %q", r.stdout.String())
	}
}
