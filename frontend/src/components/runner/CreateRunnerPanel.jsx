import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';

import { createRunner } from '../../api/runners.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useJobProgress } from '../../hooks/useJobProgress.js';
import { autoFocusField } from '../../lib/focus.js';
import ContainerImageField from '../container/ContainerImageField.jsx';
import Button, { ButtonLink } from '../shared/Button.jsx';
import ErrorBanner from '../shared/ErrorBanner.jsx';
import { FormField } from '../shared/FormModalChrome.jsx';
import { IconLink } from '../shared/IconButton.jsx';
import PageBody from '../shared/PageBody.jsx';
import { createRunnerBody, defaultRunnerDraft, runnerDraftProblems } from './runnerForms.js';

const STEP_LABELS = {
  'using-local': 'Using the local image…',
  pulling: 'Pulling the image…',
};

/**
 * New runner (docs/specs/UI-RUNNER.md, New runner): a name and an image, typed or picked
 * with Browse. The create is a job (it pulls an image the library does not hold); its
 * end opens the runner's page if the user is still here, where the rest is set.
 */
export default function CreateRunnerPanel() {
  const navigate = useNavigate();
  const [draft, setDraft] = useState(defaultRunnerDraft);

  const create = useCommand();
  const creating = create.busy;
  const [jobId, setJobId] = useState(null);
  const progress = useJobProgress(jobId);

  /* The create outlives this page (it stays in the jobs tray): its end opens the new
   * runner only while the user is still here. */
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const blocked = Object.values(runnerDraftProblems(draft))[0] ?? null;

  const submit = (e) => {
    e.preventDefault();
    if (blocked || creating) return;
    const body = createRunnerBody(draft);
    create.run(() => createRunner(body), {
      job: true,
      onAck: (ack) => setJobId(ack.jobId),
      onDone: () => {
        if (mountedRef.current) navigate(`/runner/${encodeURIComponent(body.name)}`);
      },
    }).then(() => setJobId(null));
  };

  const step = progress?.step ?? null;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-surface-border bg-surface-card px-4">
        <IconLink to="/host/overview" icon={ArrowLeft} label="Back" size="lg" />
        <h1 className="text-sm font-semibold text-text-primary">New runner</h1>
      </div>

      <PageBody narrow>
        <form onSubmit={submit} className="space-y-4 rounded-card border border-surface-border bg-surface-card p-4 shadow-card">
          <FormField label="Name" htmlFor="new-runner-name">
            <input
              id="new-runner-name"
              ref={autoFocusField}
              type="text"
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              disabled={creating}
              maxLength={40}
              autoComplete="off"
              spellCheck={false}
              placeholder="bench"
              className="input-field"
            />
          </FormField>

          <FormField
            label="Image"
            htmlFor="new-runner-image"
            hint="Each run starts a fresh container of it. Its variables, folders and limits are set on its page, before its first run."
          >
            <ContainerImageField
              id="new-runner-image"
              value={draft.image}
              onChange={(image) => setDraft((d) => ({ ...d, image }))}
              disabled={creating}
            />
          </FormField>

          <ErrorBanner error={create.error} onDismiss={create.dismiss} />

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-surface-border pt-3">
            {creating && (
              <span className="mr-auto flex min-w-0 items-center gap-2 text-xs text-text-muted" role="status">
                <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden />
                <span className="truncate" title={progress?.detail ?? undefined}>
                  {step ? STEP_LABELS[step] ?? step : 'Creating the runner…'}
                </span>
              </span>
            )}
            <ButtonLink to="/host/overview">Cancel</ButtonLink>
            <Button variant="primary" type="submit" busy={creating} disabled={!!blocked} title={blocked ?? undefined}>Create</Button>
          </div>
        </form>
      </PageBody>
    </div>
  );
}
