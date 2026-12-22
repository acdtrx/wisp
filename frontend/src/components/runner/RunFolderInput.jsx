import { useRef } from 'react';
import { FileArchive, FilePlus, X } from 'lucide-react';

import { formatBytes } from '../../utils/formatters.js';
import IconButton from '../shared/IconButton.jsx';
import { addFiles } from './runDraft.js';

/** One picked file: its name, its size, and a way to take it back. */
function PickedFile({ file, what, onRemove, disabled }) {
  return (
    <li className="flex items-center gap-2 text-xs">
      <span className="min-w-0 flex-1 truncate font-mono text-text-primary" title={file.name}>{file.name}</span>
      <span className="shrink-0 text-text-muted">{what} · {formatBytes(file.size)}</span>
      <IconButton icon={X} size="xs" label={`Remove ${file.name}`} disabled={disabled} onClick={onRemove} />
    </li>
  );
}

/**
 * A folder of the runner in the Run dialog's Input (docs/specs/UI-RUNNER.md, The Run
 * dialog): its name and path, a control that picks its archive and one that adds files,
 * and what is picked, each with its size. `picked` is the draft's `folderInput`; `onPick` gets the fields that change.
 */
export default function RunFolderInput({ folder, picked, onPick, disabled }) {
  const archiveInput = useRef(null);
  const filesInput = useRef(null);
  return (
    <div className="border-t border-surface-border py-1.5 first:border-t-0">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <span className="block truncate text-sm text-text-primary">{folder.name}</span>
          <span className="block truncate font-mono text-[11px] text-text-muted">{folder.containerPath}</span>
        </div>
        <input
          ref={archiveInput}
          type="file"
          accept=".tar.gz,.tgz,application/gzip"
          aria-label={`Archive for ${folder.name}`}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onPick({ archive: file });
            e.target.value = ''; // the same file can be picked again after it was removed
          }}
        />
        <IconButton
          icon={FileArchive}
          variant="neutral"
          label={`${picked.archive ? 'Change' : 'Pick'} the archive for ${folder.name}`}
          disabled={disabled}
          onClick={() => archiveInput.current?.click()}
        />
        <input
          ref={filesInput}
          type="file"
          multiple
          aria-label={`Files for ${folder.name}`}
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) onPick({ files: addFiles(picked.files, files) });
            e.target.value = '';
          }}
        />
        <IconButton
          icon={FilePlus}
          variant="neutral"
          label={`Add files to ${folder.name}`}
          disabled={disabled}
          onClick={() => filesInput.current?.click()}
        />
      </div>
      {(picked.archive || picked.files.length > 0) && (
        <ul className="mt-1 space-y-0.5">
          {picked.archive && (
            <PickedFile file={picked.archive} what="archive" disabled={disabled} onRemove={() => onPick({ archive: null })} />
          )}
          {picked.files.map((file) => (
            <PickedFile
              key={file.name}
              file={file}
              what="file"
              disabled={disabled}
              onRemove={() => onPick({ files: picked.files.filter((f) => f !== file) })}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
