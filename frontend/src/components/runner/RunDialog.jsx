import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, Plus, X } from 'lucide-react';

import { startRun } from '../../api/runners.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useRecord } from '../../hooks/useRecord.js';
import { useWorkloadBusy, workloadBusyReason } from '../../store/backgroundJobsStore.js';
import { RECORD } from '../../store/records.js';
import Button from '../shared/Button.jsx';
import FormModal from '../shared/FormModal.jsx';
import { FormField } from '../shared/FormModalChrome.jsx';
import IconButton from '../shared/IconButton.jsx';
import RecordError from '../shared/RecordError.jsx';
import {
  defaultRunDraft, emptyEnvRow, folderInput, LABEL_MAX, runDraftProblems, runStart, withFolderInput,
} from './runDraft.js';
import RunFolderInput from './RunFolderInput.jsx';

const NO_FOLDERS = [];

/**
 * The Run dialog (docs/specs/UI-RUNNER.md): a label, an input for each of the
 * runner's folders, and variables for this run, each optional. Start sends the start;
 * while an input uploads the dialog shows how much is sent and stays open. Once the
 * server named the run the dialog closes and the run's page opens; a refusal stays in
 * the dialog. While a job holds the runner Start is off, naming the job; while the
 * runner's folders are read it is off too, and a failed read is shown with its Retry.
 */
export default function RunDialog({ runner, onClose }) {
  const navigate = useNavigate();
  const record = useRecord(RECORD.RUNNER, runner);
  const folders = record.data?.folders ?? NO_FOLDERS;
  /* The runner's folders say whether a start takes an input: until they are read there
   * is no Start; a failed read leaves a start without one. */
  const known = record.data != null;
  const reading = !known && (record.status === 'loading' || record.reading);
  const [draft, setDraft] = useState(defaultRunDraft);
  const [sent, setSent] = useState(null);
  const start = useCommand();
  const busy = workloadBusyReason(useWorkloadBusy({ type: 'runner', name: runner })) ?? null;
  const blocked = busy
    ?? (record.status === 'gone' ? `No runner named ${runner}` : null)
    ?? (reading ? 'Reading the runner…' : null)
    ?? Object.values(runDraftProblems(draft))[0] ?? null;

  const setRow = (id, field, value) => setDraft((d) => ({ ...d, env: d.env.map((r) => (r.id === id ? { ...r, [field]: value } : r)) }));

  const submit = () => {
    setSent(null);
    start.run(() => startRun(runner, runStart(draft, folders), { onProgress: setSent }), {
      onDone: ({ name }) => {
        onClose();
        navigate(`/runner/${encodeURIComponent(runner)}/run/${encodeURIComponent(name)}`);
      },
    });
  };

  const uploading = start.busy && sent != null;

  return (
    <FormModal
      title="Run"
      subtitle={runner}
      save={start}
      saveLabel="Start"
      blocked={blocked}
      onClose={onClose}
      size="md"
      onSubmit={submit}
      footerStart={uploading && (
        <span className="text-xs text-text-muted" role="status">
          {sent < 100 ? `Sending the input… ${sent}%` : 'Input sent, checking it…'}
        </span>
      )}
    >
      <RecordError record={record} what="runner" />
      <FormField label="Label" htmlFor="run-label" hint={runDraftProblems(draft).label ?? 'Optional: shown with the run, to tell it apart.'}>
        <input
          id="run-label"
          type="text"
          value={draft.label}
          onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
          maxLength={LABEL_MAX + 1}
          autoComplete="off"
          disabled={start.busy}
          className="input-field"
        />
      </FormField>

      {reading && (
        <p className="flex items-center gap-1.5 text-xs text-text-muted" role="status">
          <Loader2 size={12} className="animate-spin" aria-hidden /> Reading the runner&rsquo;s folders…
        </p>
      )}
      {!known && record.status === 'error' && !record.reading && (
        <p className="text-xs text-text-muted">Its folders could not be read: Retry above to give the run an input, or start it without one.</p>
      )}
      {folders.length > 0 && (
        <fieldset>
          <legend className="mb-1 text-xs font-medium text-text-secondary">Input</legend>
          <div className="rounded-md border border-surface-border px-3">
            {folders.map((f) => (
              <RunFolderInput
                key={f.name}
                folder={f}
                picked={folderInput(draft, f.name)}
                onPick={(picked) => setDraft((d) => withFolderInput(d, f.name, picked))}
                disabled={start.busy}
              />
            ))}
          </div>
          <p className="mt-1 text-[11px] text-text-muted">
            {runDraftProblems(draft).input ?? 'Optional: for each folder, a .tar.gz of its content, and files put at its top, over the archive’s. A folder with nothing picked starts empty.'}
          </p>
        </fieldset>
      )}

      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs font-medium text-text-secondary">Variables for this run</span>
          <Button
            size="xs"
            variant="ghost"
            icon={Plus}
            disabled={start.busy}
            onClick={() => setDraft((d) => ({ ...d, env: [...d.env, emptyEnvRow()] }))}
          >
            Add variable
          </Button>
        </div>
        <div className="space-y-1.5">
          {draft.env.map((row) => (
            <div key={row.id} className="flex items-center gap-1.5">
              <input
                type="text"
                aria-label="Name"
                placeholder="NAME"
                value={row.key}
                onChange={(e) => setRow(row.id, 'key', e.target.value)}
                disabled={start.busy}
                autoComplete="off"
                spellCheck={false}
                className="input-field min-w-0 flex-1 font-mono"
              />
              <input
                type="text"
                aria-label="Value"
                placeholder="value"
                value={row.value}
                onChange={(e) => setRow(row.id, 'value', e.target.value)}
                disabled={start.busy}
                autoComplete="off"
                spellCheck={false}
                className="input-field min-w-0 flex-1 font-mono"
              />
              <IconButton
                icon={X}
                label={`Remove ${row.key || 'the variable'}`}
                disabled={start.busy}
                onClick={() => setDraft((d) => ({ ...d, env: d.env.filter((r) => r.id !== row.id) }))}
              />
            </div>
          ))}
        </div>
        <p className="mt-1 text-[11px] text-text-muted">
          {runDraftProblems(draft).env ?? 'Over the runner’s own. They are stored and shown with the run: put a secret in the runner’s environment instead.'}
        </p>
      </div>
    </FormModal>
  );
}
