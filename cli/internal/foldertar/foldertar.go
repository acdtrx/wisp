// Package foldertar writes folders as one .tar.gz, as they are read, each
// under its name at the top level: the input of a run (docs/specs/CLI.md,
// Starting a run). Modes, symbolic links and empty folders are kept; a link
// is sent as a link, never followed.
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

// Folder is one folder sent: its name in the archive, the folder itself,
// and what List found in it.
type Folder struct {
	Name    string
	FS      fs.FS
	Entries []Entry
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

// Write writes the folders to w as one .tar.gz, each file's content read
// from what read answers for its folder and path, as it is written.
func Write(w io.Writer, folders []Folder, read func(folder Folder, path string) io.Reader) error {
	gz := gzip.NewWriter(w)
	tw := tar.NewWriter(gz)
	for _, f := range folders {
		info, err := fs.Stat(f.FS, ".")
		if err != nil {
			return fmt.Errorf("%s: %w", f.Name, err)
		}
		if err := tw.WriteHeader(header(f.Name+"/", tar.TypeDir, info, "")); err != nil {
			return err
		}
		for _, e := range f.Entries {
			if err := writeEntry(tw, f, e, read); err != nil {
				return err
			}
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

func writeEntry(tw *tar.Writer, f Folder, e Entry, read func(folder Folder, path string) io.Reader) error {
	name := f.Name + "/" + e.Path
	info, err := fs.Lstat(f.FS, e.Path)
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	switch {
	case e.Mode.IsDir():
		return tw.WriteHeader(header(name+"/", tar.TypeDir, info, ""))
	case e.Mode&fs.ModeSymlink != 0:
		link, err := fs.ReadLink(f.FS, e.Path)
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		return tw.WriteHeader(header(name, tar.TypeSymlink, info, link))
	}
	if err := tw.WriteHeader(header(name, tar.TypeReg, info, "")); err != nil {
		return err
	}
	n, err := io.Copy(tw, read(f, e.Path))
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	if n != info.Size() {
		return fmt.Errorf("%s changed while it was sent: %d bytes read of %d", name, n, info.Size())
	}
	return nil
}
