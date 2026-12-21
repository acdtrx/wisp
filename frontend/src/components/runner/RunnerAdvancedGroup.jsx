import { useState } from 'react';
import { Pencil } from 'lucide-react';

import { changedFields, NOTHING_CHANGED } from '../../hooks/editorValues.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useEditor } from '../../hooks/useEditor.js';
import Card from '../shared/Card.jsx';
import FormModal from '../shared/FormModal.jsx';
import { FormField } from '../shared/FormModalChrome.jsx';
import IconButton from '../shared/IconButton.jsx';
import ValueRows from '../shared/ValueRows.jsx';
import { commandForm, commandProblems, commandSent, LATER_RUNS_NOTE } from './runnerForms.js';

/** What each run runs: the command, or the image's own. */
export default function RunnerAdvancedGroup({ config, busy, update }) {
  const [editing, setEditing] = useState(false);
  const { command } = commandForm(config);
  return (
    <Card title="Advanced" actions={<IconButton icon={Pencil} label="Edit advanced settings" reason={busy} onClick={() => setEditing(true)} />}>
      <ValueRows rows={[{ label: 'Command', value: command || 'The image’s own', mono: !!command }]} />
      {editing && <CommandEditor config={config} update={update} onClose={() => setEditing(false)} />}
    </Card>
  );
}

function CommandEditor({ config, update, onClose }) {
  const { form, start, setField, dirty } = useEditor(() => commandForm(config));
  const save = useCommand();
  const problems = commandProblems(form);
  const blocked = Object.values(problems)[0] ?? (dirty ? null : NOTHING_CHANGED);
  return (
    <FormModal
      title="Advanced"
      subtitle={config.name}
      save={save}
      blocked={blocked}
      onClose={onClose}
      size="md"
      onSubmit={() => save.run(() => update(changedFields(commandSent(form), commandSent(start))))
        .then((ok) => { if (ok) onClose(); })}
    >
      <p className="text-xs text-text-muted">{LATER_RUNS_NOTE}</p>
      <FormField
        label="Command"
        htmlFor="runner-command"
        hint={problems.command ?? 'Arguments quoted like a shell: \'a b\' is one. No shell runs; for pipes or $VARS use sh -c \'…\'. Empty: the image’s own.'}
      >
        <input
          id="runner-command"
          type="text"
          value={form.command}
          onChange={(e) => setField('command', e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="input-field font-mono"
        />
      </FormField>
    </FormModal>
  );
}
