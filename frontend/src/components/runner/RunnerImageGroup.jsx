import { RefreshCw } from 'lucide-react';

import { updateRunnerImage } from '../../api/runners.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useEditor } from '../../hooks/useEditor.js';
import ContainerImageField from '../container/ContainerImageField.jsx';
import Card from '../shared/Card.jsx';
import FormModal from '../shared/FormModal.jsx';
import { FormField } from '../shared/FormModalChrome.jsx';
import IconButton from '../shared/IconButton.jsx';
import ValueRows from '../shared/ValueRows.jsx';
import { imageProblems, imageUpdateSent, LATER_RUNS_NOTE } from './runnerForms.js';

/** The image each run starts from, and the digest the library holds for it now. */
export default function RunnerImageGroup({ config, busy, onUpdate }) {
  return (
    <Card title="Image" actions={<IconButton icon={RefreshCw} label="Update image" reason={busy} onClick={onUpdate} />}>
      <ValueRows
        rows={[
          { label: 'Image', value: config.image || '—', mono: true },
          { label: 'Digest', value: config.imageDigest ?? 'Not in the library', mono: config.imageDigest != null },
        ]}
      />
    </Card>
  );
}

/**
 * Update image (docs/specs/API-RUNNERS.md, Runners): the runner's image pulled again, or
 * another one typed or picked with Browse. A job, which can take as long as a pull: the
 * form stays open until the server took it (a refusal stays in the form), then hands its
 * ack to `onStarted`, the page that follows it to its end, and closes.
 */
export function RunnerImageEditor({ config, onStarted, onClose }) {
  const { form, setField } = useEditor(() => ({ image: config.image || '' }));
  const save = useCommand();
  const image = imageUpdateSent(form, config.image);
  const blocked = Object.values(imageProblems(form))[0] ?? null;
  return (
    <FormModal
      title="Update image"
      subtitle={config.name}
      save={save}
      saveLabel={image ? 'Update' : 'Pull again'}
      blocked={blocked}
      onClose={onClose}
      onSubmit={() => save.run(() => updateRunnerImage(config.name, image), {
        onDone: (ack) => { onStarted(ack); onClose(); },
      })}
    >
      <p className="text-xs text-text-muted">{LATER_RUNS_NOTE}</p>
      <FormField
        label="Image"
        htmlFor="runner-image"
        hint={image ? `The runner moves to ${image}.` : 'Its own image, pulled again for a newer one.'}
      >
        <ContainerImageField id="runner-image" value={form.image} onChange={(v) => setField('image', v)} />
      </FormField>
    </FormModal>
  );
}
