//go:build unix

package foldertar

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

func TestWhatAnArchiveDoesNotTakeIsRefusedBeforeAnythingIsSent(t *testing.T) {
	root := t.TempDir()
	if err := syscall.Mkfifo(filepath.Join(root, "fifo"), 0o600); err != nil {
		t.Skip("no fifo here:", err)
	}
	_, err := List(os.DirFS(root))
	if err == nil || !strings.Contains(err.Error(), "fifo") {
		t.Fatalf("err %v", err)
	}
}
