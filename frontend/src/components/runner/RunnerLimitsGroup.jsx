import { useState } from 'react';
import { Pencil } from 'lucide-react';

import { changedFields, NOTHING_CHANGED } from '../../hooks/editorValues.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useEditor } from '../../hooks/useEditor.js';
import { formatMemory } from '../../utils/formatters.js';
import Card from '../shared/Card.jsx';
import FormModal from '../shared/FormModal.jsx';
import { FormField } from '../shared/FormModalChrome.jsx';
import IconButton from '../shared/IconButton.jsx';
import ValueRows from '../shared/ValueRows.jsx';
import { LATER_RUNS_NOTE, limitsForm, limitsProblems, limitsSent } from './runnerForms.js';

const cores = (n) => `${n} ${Number(n) === 1 ? 'core' : 'cores'}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What each run may use, how long a stop waits for it, and how many ended runs are kept. */
export default function RunnerLimitsGroup({ config, busy, update }) {
  const [editing, setEditing] = useState(false);
  return (
    <Card title="Limits" actions={<IconButton icon={Pencil} label="Edit limits" reason={busy} onClick={() => setEditing(true)} />}>
      <ValueRows
        rows={[
          { label: 'CPU per run', value: config.cpuLimit == null ? 'None' : cores(config.cpuLimit) },
          { label: 'Memory per run', value: config.memoryLimitMiB == null ? 'None' : formatMemory(config.memoryLimitMiB) },
          { label: 'Stop waits', value: plural(config.stopGraceSeconds, 'second', 'seconds') },
          { label: 'Ended runs kept', value: plural(config.keepRuns, 'run', 'runs') },
        ]}
      />
      {editing && <LimitsEditor config={config} update={update} onClose={() => setEditing(false)} />}
    </Card>
  );
}

function LimitsEditor({ config, update, onClose }) {
  const { form, start, setField, dirty } = useEditor(() => limitsForm(config));
  const save = useCommand();
  const problems = limitsProblems(form);
  const blocked = Object.values(problems)[0] ?? (dirty ? null : NOTHING_CHANGED);
  const field = (key, id, label, hint, inputMode, placeholder) => (
    <FormField label={label} htmlFor={id} hint={problems[key] ?? hint}>
      <input
        id={id}
        type="text"
        inputMode={inputMode}
        value={form[key]}
        onChange={(e) => setField(key, e.target.value)}
        placeholder={placeholder}
        className="input-field"
      />
    </FormField>
  );
  return (
    <FormModal
      title="Limits"
      subtitle={config.name}
      save={save}
      blocked={blocked}
      onClose={onClose}
      onSubmit={() => save.run(() => update(changedFields(limitsSent(form), limitsSent(start))))
        .then((ok) => { if (ok) onClose(); })}
    >
      <p className="text-xs text-text-muted">{LATER_RUNS_NOTE}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {field('cpuLimit', 'runner-cpu', 'CPU per run (cores)', 'Empty: no limit.', 'decimal', 'None')}
        {field('memoryLimitMiB', 'runner-memory', 'Memory per run (MB)', 'Empty: no limit.', 'numeric', 'None')}
        {field('stopGraceSeconds', 'runner-grace', 'Stop waits (seconds)', 'Then the run is killed.', 'numeric')}
        {field('keepRuns', 'runner-keep', 'Ended runs kept', 'The oldest past it is removed, with its log and output.', 'numeric')}
      </div>
    </FormModal>
  );
}
