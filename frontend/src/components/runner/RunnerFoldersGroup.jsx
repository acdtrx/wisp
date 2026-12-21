import { useState } from 'react';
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

/**
 * The folders each run gets (UI-RUNNER.md, Folders): its name, its path in the
 * container, and whether it is kept once the run ended. Add and Edit open its editor;
 * Remove acts at once and deletes nothing, the runs that had it keep theirs. Every
 * change sends the whole list.
 */
export default function RunnerFoldersGroup({ config, busy, act, update }) {
  /* The open editor: the index of the folder it edits (null: a new one). */
  const [editing, setEditing] = useState(undefined);
  const folders = config.folders ?? [];

  const remove = (index) => act.run(() => update({ folders: foldersWithout(folders, index) }), {
    key: `folder:${folders[index].name}`, about: `Couldn't remove the folder ${folders[index].name}`,
  });

  return (
    <Card
      title="Folders"
      actions={<IconButton icon={Plus} kindIcon={FolderOpen} variant="primary" label="Add folder" reason={busy} onClick={() => setEditing(null)} />}
    >
      {folders.length === 0 ? (
        <p className="py-1 text-sm text-text-muted">None. A folder is where a run&rsquo;s input goes, or what it leaves behind.</p>
      ) : (
        <div>
          {folders.map((folder, index) => (
            <GroupItem
              key={folder.name}
              title={folder.name}
              detail={`${folder.containerPath} · ${folder.keep ? 'Kept' : 'Not kept'}`}
              actions={(
                <>
                  <IconButton icon={Pencil} label={`Edit the folder ${folder.name}`} reason={busy} onClick={() => setEditing(index)} />
                  <IconButton
                    icon={Trash2}
                    variant="danger"
                    label={`Remove the folder ${folder.name}`}
                    reason={busy}
                    busy={act.isBusy(`folder:${folder.name}`)}
                    onClick={() => remove(index)}
                  />
                </>
              )}
            />
          ))}
        </div>
      )}
      {editing !== undefined && (
        <FolderEditor config={config} index={editing} update={update} onClose={() => setEditing(undefined)} />
      )}
    </Card>
  );
}

function FolderEditor({ config, index, update, onClose }) {
  const folders = config.folders ?? [];
  const { form, setField, dirty } = useEditor(() => folderForm(index == null ? null : folders[index]));
  const save = useCommand();
  const problems = folderProblems(form);
  const blocked = Object.values(problems)[0] ?? (dirty ? null : NOTHING_CHANGED);
  return (
    <FormModal
      title={index == null ? 'Add folder' : 'Edit folder'}
      subtitle={index == null ? config.name : folders[index].name}
      save={save}
      blocked={blocked}
      onClose={onClose}
      onSubmit={() => save.run(() => update({ folders: foldersWith(folders, index, folderSent(form)) }))
        .then((ok) => { if (ok) onClose(); })}
    >
      <p className="text-xs text-text-muted">{LATER_RUNS_NOTE}</p>
      <FormField label="Name" htmlFor="runner-folder-name" hint={problems.name ?? 'What a start\u2019s input fills it by, and its name in the output.'}>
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
        hint="A kept folder is the run's output, fetched as one archive. One that is not kept is deleted with the run's container."
        checked={form.keep}
        onChange={(e) => setField('keep', e.target.checked)}
      />
    </FormModal>
  );
}
