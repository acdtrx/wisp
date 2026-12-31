import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Pencil, Plus, Trash2 } from 'lucide-react';

import { NOTHING_CHANGED } from '../../hooks/editorValues.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useEditor } from '../../hooks/useEditor.js';
import Card from '../shared/Card.jsx';
import FormModal from '../shared/FormModal.jsx';
import { FormCheckbox, FormField } from '../shared/FormModalChrome.jsx';
import GroupItem from '../shared/GroupItem.jsx';
import IconButton from '../shared/IconButton.jsx';
import { folderForm, folderProblems, folderSent, foldersWith, foldersWithout, LATER_RUNS_NOTE } from './runnerForms.js';

/** The command key of a folder's Remove: `folder:<name>`. */
const FOLDER_KEY = 'folder:';

/**
 * The folders each run gets (docs/specs/UI-RUNNER.md, The runner's page): its name, its
 * path in the container, and whether it is kept once the run ended. Add and Edit open its
 * editor; Remove acts at once and deletes nothing, the runs that had it keep theirs. Every
 * change sends the whole list, so while one Remove runs every folder control is off, and
 * the next change starts from the list the server took: the one last sent, until the record
 * is read again.
 */
export default function RunnerFoldersGroup({ config, busy, act, update }) {
  /* The open editor: the name of the folder it edits (null: a new one). */
  const [editing, setEditing] = useState(undefined);
  const folders = config.folders ?? [];
  const removing = act.running.some((key) => typeof key === 'string' && key.startsWith(FOLDER_KEY));

  /* The list the server took last, until the record brings the server's own. */
  const tookRef = useRef(null);
  useEffect(() => { tookRef.current = null; }, [config.folders]);
  const send = async (change) => {
    const list = change(tookRef.current ?? folders);
    await update({ folders: list });
    tookRef.current = list;
  };

  const remove = (name) => act.run(() => send((list) => foldersWithout(list, name)), {
    key: `${FOLDER_KEY}${name}`, about: `Couldn't remove the folder ${name}`,
  });

  return (
    <Card
      title="Folders"
      actions={<IconButton icon={Plus} kindIcon={FolderOpen} variant="primary" label="Add folder" reason={busy} disabled={removing} onClick={() => setEditing(null)} />}
    >
      {folders.length === 0 ? (
        <p className="py-1 text-sm text-text-muted">None. A folder is where a run&rsquo;s input goes, or what it leaves behind.</p>
      ) : (
        <div>
          {folders.map((folder) => (
            <GroupItem
              key={folder.name}
              title={folder.name}
              detail={`${folder.containerPath} · ${folder.keep ? 'Kept' : 'Not kept'}`}
              actions={(
                <>
                  <IconButton
                    icon={Pencil}
                    label={`Edit the folder ${folder.name}`}
                    reason={busy}
                    disabled={removing}
                    onClick={() => setEditing(folder.name)}
                  />
                  <IconButton
                    icon={Trash2}
                    variant="danger"
                    label={`Remove the folder ${folder.name}`}
                    reason={busy}
                    disabled={removing}
                    busy={act.isBusy(`${FOLDER_KEY}${folder.name}`)}
                    onClick={() => remove(folder.name)}
                  />
                </>
              )}
            />
          ))}
        </div>
      )}
      {editing !== undefined && (
        <FolderEditor config={config} name={editing} send={send} onClose={() => setEditing(undefined)} />
      )}
    </Card>
  );
}

/**
 * A folder's editor, by its `name` (null: a new one); `send` applies its change to the
 * list the server holds. Its folder removed while it is open, its Save is off.
 */
function FolderEditor({ config, name, send, onClose }) {
  const folders = config.folders ?? [];
  const folder = name == null ? null : folders.find((f) => f.name === name) ?? null;
  const { form, setField, dirty } = useEditor(() => folderForm(folder));
  const save = useCommand();
  const problems = folderProblems(form);
  const gone = name != null && !folder ? `The folder ${name} is no longer there.` : null;
  const blocked = gone ?? Object.values(problems)[0] ?? (dirty ? null : NOTHING_CHANGED);
  return (
    <FormModal
      title={name == null ? 'Add folder' : 'Edit folder'}
      subtitle={name ?? config.name}
      save={save}
      blocked={blocked}
      onClose={onClose}
      onSubmit={() => save.run(() => send((list) => foldersWith(list, name, folderSent(form))))
        .then((ok) => { if (ok) onClose(); })}
    >
      <p className="text-xs text-text-muted">{LATER_RUNS_NOTE}</p>
      {gone && <p className="text-xs text-status-stopped" role="status">{gone}</p>}
      <FormField label="Name" htmlFor="runner-folder-name" hint={problems.name ?? 'What a start\u2019s input and a fetch of the output name it by.'}>
        <input
          id="runner-folder-name"
          type="text"
          value={form.name}
          onChange={(e) => setField('name', e.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder="output"
          className="input-field"
        />
      </FormField>
      <FormField label="Path in the container" htmlFor="runner-folder-path" hint={problems.containerPath}>
        <input
          id="runner-folder-path"
          type="text"
          value={form.containerPath}
          onChange={(e) => setField('containerPath', e.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder="/output"
          className="input-field font-mono"
        />
      </FormField>
      <FormCheckbox
        label="Keep it once the run ended"
        hint="A kept folder is part of the run's output, fetched as an archive or file by file. One that is not kept is deleted when the run ends."
        checked={form.keep}
        onChange={(e) => setField('keep', e.target.checked)}
      />
    </FormModal>
  );
}
