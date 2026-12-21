import { useState } from 'react';
import { Pencil } from 'lucide-react';

import { NOTHING_CHANGED } from '../../hooks/editorValues.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useEditor } from '../../hooks/useEditor.js';
import { useRecord } from '../../hooks/useRecord.js';
import { RECORD } from '../../store/records.js';
import { bridgeChoice } from '../shared/bridgeChoice.js';
import Card from '../shared/Card.jsx';
import FormModal from '../shared/FormModal.jsx';
import { FormField } from '../shared/FormModalChrome.jsx';
import IconButton from '../shared/IconButton.jsx';
import RecordError from '../shared/RecordError.jsx';
import ValueRows from '../shared/ValueRows.jsx';
import { LATER_RUNS_NOTE } from './runnerForms.js';

const NO_BRIDGES = [];

/** The bridge each run sits on, with an address of its own on the LAN. */
export default function RunnerNetworkGroup({ config, busy, update }) {
  const [editing, setEditing] = useState(false);
  return (
    <Card title="Network" actions={<IconButton icon={Pencil} label="Edit network" reason={busy} onClick={() => setEditing(true)} />}>
      <ValueRows rows={[{ label: 'Bridge', value: config.network?.interface || '—' }]} />
      {editing && <NetworkEditor config={config} update={update} onClose={() => setEditing(false)} />}
    </Card>
  );
}

function NetworkEditor({ config, update, onClose }) {
  const { form, setField, dirty } = useEditor(() => ({ interface: config.network?.interface ?? '' }));
  const save = useCommand();
  const bridges = useRecord(RECORD.HOST_BRIDGES);
  const bridgeList = bridges.data ?? NO_BRIDGES;
  const blocked = form.interface === '' ? 'Pick a bridge.' : (dirty ? null : NOTHING_CHANGED);
  return (
    <FormModal
      title="Network"
      subtitle={config.name}
      save={save}
      blocked={blocked}
      onClose={onClose}
      onSubmit={() => save.run(() => update({ network: { interface: form.interface } })).then((ok) => { if (ok) onClose(); })}
    >
      <p className="text-xs text-text-muted">{LATER_RUNS_NOTE}</p>
      <RecordError record={bridges} what="host bridges" />
      <FormField label="Bridge" htmlFor="runner-bridge">
        <select id="runner-bridge" value={form.interface} onChange={(e) => setField('interface', e.target.value)} className="input-field">
          {!form.interface && <option value="">{bridgeChoice(bridges)}</option>}
          {bridgeList.map((b) => <option key={b} value={b}>{b}</option>)}
          {form.interface && !bridgeList.includes(form.interface) && <option value={form.interface}>{form.interface}</option>}
        </select>
      </FormField>
    </FormModal>
  );
}
