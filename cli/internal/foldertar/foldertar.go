// Package foldertar writes a folder's content as a .tar.gz, as it is read:
// what a start takes for a runner's folder (docs/specs/CLI.md, Starting a
// run). The entries are what is in the folder, never its own name. Modes,
// symbolic links and empty folders are kept; a link is sent as a link, never
// followed.
package foldertar

import (
	"archive/tar"
	"compress/gzip"
	"fmt"
	"io"
	"io/fs"
	"time"
)

// Entry is one thing a folder's archive holds.
type Entry struct {
	Path string      // slash-separated, relative to the folder
	Mode fs.FileMode // its type and permission bits
}

// List walks fsys, a folder, and answers what its archive holds: every
// folder (an empty one too), every file and every symbolic link. Anything
// else (a device, a socket, a fifo) is an error that names it, before
// anything is sent.
func List(fsys fs.FS) ([]Entry, error) {
	var entries []Entry
	err := fs.WalkDir(fsys, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if path == "." {
			return nil
		}
		mode := d.Type()
		switch {
		case mode.IsDir(), mode.IsRegular(), mode&fs.ModeSymlink != 0:
			entries = append(entries, Entry{Path: path, Mode: mode})
		default:
			return fmt.Errorf("%s is not a file, a folder or a symbolic link (%s), and is not sent", path, mode)
		}
		return nil
	})
	return entries, err
}

// Write writes the content of fsys to w as one .tar.gz: the entries List
// answered for it, each file's content read from what read answers for its
// path, as it is written.
func Write(w io.Writer, fsys fs.FS, entries []Entry, read func(path string) io.Reader) error {
	gz := gzip.NewWriter(w)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		if err := writeEntry(tw, fsys, e, read); err != nil {
			return err
		}
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return gz.Close()
}

// header is an entry's tar header: its mode and time kept, no owner (what a
// start unpacks belongs to the run's user).
func header(name string, kind byte, info fs.FileInfo, link string) *tar.Header {
	h := &tar.Header{
		Typeflag: kind,
		Name:     name,
		Linkname: link,
		Mode:     int64(info.Mode().Perm()),
		ModTime:  info.ModTime().Truncate(time.Second),
		Format:   tar.FormatPAX,
	}
	if info.Mode()&fs.ModeSticky != 0 {
		h.Mode = int64(info.Mode().Perm()) | 0o1000
	}
	if kind == tar.TypeReg {
		h.Size = info.Size()
	}
	return h
}

func writeEntry(tw *tar.Writer, fsys fs.FS, e Entry, read func(path string) io.Reader) error {
	info, err := fs.Lstat(fsys, e.Path)
	if err != nil {
		return fmt.Errorf("%s: %w", e.Path, err)
	}
	switch {
	case e.Mode.IsDir():
		return tw.WriteHeader(header(e.Path+"/", tar.TypeDir, info, ""))
	case e.Mode&fs.ModeSymlink != 0:
		link, err := fs.ReadLink(fsys, e.Path)
		if err != nil {
			return fmt.Errorf("%s: %w", e.Path, err)
		}
		return tw.WriteHeader(header(e.Path, tar.TypeSymlink, info, link))
	}
	if err := tw.WriteHeader(header(e.Path, tar.TypeReg, info, "")); err != nil {
		return err
	}
	n, err := io.Copy(tw, read(e.Path))
	if err != nil {
		return fmt.Errorf("%s: %w", e.Path, err)
	}
	if n != info.Size() {
		return fmt.Errorf("%s changed while it was sent: %d bytes read of %d", e.Path, n, info.Size())
	}
	return nil
}
