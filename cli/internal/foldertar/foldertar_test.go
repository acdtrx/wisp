package foldertar

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAFoldersContentIsArchivedWithModesLinksAndEmptyFolders(t *testing.T) {
	root := t.TempDir()
	spec := filepath.Join(root, "spec")
	when := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	for _, d := range []string{"nested/deep", "empty"} {
		if err := os.MkdirAll(filepath.Join(spec, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	os.WriteFile(filepath.Join(spec, "run.json"), []byte(`{"n":1}`), 0o640)
	os.WriteFile(filepath.Join(spec, "nested/deep/tool"), []byte("#!/bin/sh\n"), 0o751)
	os.Chtimes(filepath.Join(spec, "run.json"), when, when)
	if err := os.Symlink("run.json", filepath.Join(spec, "again")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/etc", filepath.Join(spec, "outside")); err != nil {
		t.Fatal(err)
	}
	fsys := os.DirFS(spec)
	entries, err := List(fsys)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	read := func(path string) io.Reader {
		file, err := fsys.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { file.Close() })
		return file
	}
	if err := Write(&out, fsys, entries, read); err != nil {
		t.Fatal(err)
	}
	gz, err := gzip.NewReader(&out)
	if err != nil {
		t.Fatal(err)
	}
	tr := tar.NewReader(gz)
	got := map[string]*tar.Header{}
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		got[h.Name] = h
	}
	want := map[string]byte{
		"empty/": tar.TypeDir, "nested/": tar.TypeDir, "nested/deep/": tar.TypeDir,
		"nested/deep/tool": tar.TypeReg, "run.json": tar.TypeReg, "again": tar.TypeSymlink, "outside": tar.TypeSymlink,
	}
	if len(got) != len(want) {
		t.Errorf("%d entries: %v", len(got), got)
	}
	for name, kind := range want {
		h, ok := got[name]
		if !ok || h.Typeflag != kind {
			t.Errorf("%s: %+v", name, h)
		}
	}
	if h := got["run.json"]; h.Mode != 0o640 || !h.ModTime.Equal(when) || h.Size != 7 || h.Uid != 0 || h.Uname != "" {
		t.Errorf("run.json: %+v", h)
	}
	if got["nested/deep/tool"].Mode != 0o751 {
		t.Errorf("tool's mode %o", got["nested/deep/tool"].Mode)
	}
	if got["outside"].Linkname != "/etc" || got["again"].Linkname != "run.json" {
		t.Error("a link is sent as a link")
	}
}
