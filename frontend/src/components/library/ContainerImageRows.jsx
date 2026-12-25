import { useState } from 'react';
import { ChevronDown, ChevronUp, Package, RefreshCw, Trash2 } from 'lucide-react';

import { dataTableInteractiveRowClass, DataTableRowActions, DataTableTd } from '../shared/DataTableChrome.jsx';
import Button from '../shared/Button.jsx';
import IconButton from '../shared/IconButton.jsx';
import { formatBytes, formatRelativeTime } from '../../utils/formatters.js';
import { countImagesInUse, imageUsersText, isLocalImage, shortDigest, versionLabel } from './containerImages.js';

function OciTypeBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-status-running-soft px-2 py-0.5 text-[11px] font-medium text-status-running">
      <Package size={12} /> OCI
    </span>
  );
}

/** The In use mark, below the name: `text` says what uses the image, or how many versions are in use. */
function InUseMark({ text }) {
  return (
    <div className="mt-1 flex items-start gap-1.5 text-xs font-normal text-text-secondary">
      <span className="shrink-0 whitespace-nowrap rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-text">In use</span>
      <span className="min-w-0 break-normal py-px wrap-anywhere">{text}</span>
    </div>
  );
}

/** In the mark's place when Wisp cannot tell what uses the image. */
function UseUnknown() {
  return (
    <div className="mt-1 text-xs font-normal text-text-muted" title="Wisp cannot read every container and runner, so it cannot tell what uses this image">
      Use unknown
    </div>
  );
}

/** One image: a row of its own, or with `version` a row below its repository's. */
function ImageRow({ image, version = false, compactPicker, onSelect, onDelete, onCheckUpdate, checkState, deleting }) {
  const thisChecking = checkState.running && checkState.currentRef === image.name;
  return (
    <tr className={dataTableInteractiveRowClass}>
      <DataTableTd className="max-w-56 break-all text-sm font-medium text-text-primary">
        <div className={version ? 'pl-5' : undefined}>
          {version ? versionLabel(image.name) : image.name}
          {image.usedBy == null ? <UseUnknown /> : image.usedBy.length > 0 && <InUseMark text={imageUsersText(image.usedBy)} />}
          <div className="mt-1 flex items-center gap-2 sm:hidden">
            {!version && <OciTypeBadge />}
            <span className="text-xs font-normal text-text-muted">
              {formatBytes(image.size)}{!compactPicker && ` · ${formatRelativeTime(image.updated)}`}
            </span>
          </div>
        </div>
      </DataTableTd>
      <DataTableTd className="hidden sm:table-cell">{!version && <OciTypeBadge />}</DataTableTd>
      {!compactPicker && (
        <DataTableTd className="hidden font-mono text-xs text-text-secondary sm:table-cell">{shortDigest(image.digest)}</DataTableTd>
      )}
      <DataTableTd className="hidden text-sm text-text-secondary sm:table-cell">{formatBytes(image.size)}</DataTableTd>
      {!compactPicker && (
        <DataTableTd className="hidden text-sm text-text-muted sm:table-cell">{formatRelativeTime(image.updated)}</DataTableTd>
      )}
      <DataTableTd align="right">
        {compactPicker ? (
          <Button variant="primary" onClick={() => onSelect?.({ kind: 'oci', name: image.name, digest: image.digest })}>Select</Button>
        ) : (
          <DataTableRowActions forceVisible={deleting || thisChecking}>
            {!isLocalImage(image.name) && (
              <IconButton
                icon={RefreshCw}
                label={`Check image ${image.name} for updates`}
                title="Check this image for updates"
                size="sm"
                busy={thisChecking}
                disabled={checkState.running || deleting}
                onClick={() => onCheckUpdate(image.name)}
              />
            )}
            <IconButton
              icon={Trash2}
              label={`Delete image ${image.name}`}
              title="Delete"
              variant="danger"
              size="sm"
              busy={deleting}
              disabled={thisChecking}
              onClick={() => onDelete(image.name)}
            />
          </DataTableRowActions>
        )}
      </DataTableTd>
    </tr>
  );
}

/** The row of a repository with several versions: a click anywhere on it opens and closes it. */
function RepositoryRow({ group, compactPicker, open, onToggle }) {
  const { repository, versions } = group;
  const modified = formatRelativeTime(versions[0].updated);
  const inUse = countImagesInUse(versions);
  return (
    <tr className={`${dataTableInteractiveRowClass} cursor-pointer`} onClick={onToggle}>
      <DataTableTd className="max-w-56 break-all text-sm font-medium text-text-primary">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{repository}</span>
          {/* The keyboard's way to open the row: its click is the row's own. */}
          <Button size="xs" iconEnd={open ? ChevronUp : ChevronDown} aria-expanded={open} aria-label={`${versions.length} versions of ${repository}`}>
            {versions.length} versions
          </Button>
        </div>
        {inUse == null ? <UseUnknown /> : inUse > 0 && <InUseMark text={`${inUse} of ${versions.length} versions`} />}
        <div className="mt-1 flex items-center gap-2 sm:hidden">
          <OciTypeBadge />
          {!compactPicker && <span className="text-xs font-normal text-text-muted">{modified}</span>}
        </div>
      </DataTableTd>
      <DataTableTd className="hidden sm:table-cell"><OciTypeBadge /></DataTableTd>
      {!compactPicker && <DataTableTd className="hidden font-mono text-xs text-text-muted sm:table-cell">—</DataTableTd>}
      <DataTableTd className="hidden text-text-muted sm:table-cell">—</DataTableTd>
      {!compactPicker && <DataTableTd className="hidden text-sm text-text-muted sm:table-cell">{modified}</DataTableTd>}
      <DataTableTd />
    </tr>
  );
}

/** A repository with several versions: its row and, while it is open, a row per version. */
function RepositoryRows({ group, isDeleting, ...rowProps }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <RepositoryRow group={group} compactPicker={rowProps.compactPicker} open={open} onToggle={() => setOpen((v) => !v)} />
      {open && group.versions.map((image) => (
        <ImageRow key={image.name} image={image} version deleting={isDeleting(image.name)} {...rowProps} />
      ))}
    </>
  );
}

/**
 * The rows of one repository's images (`group`, of groupImageVersions): the image's own
 * row when it is the only one, else the repository's, which starts closed each time it
 * comes to hold several. `compactPicker` offers Select in place of the row's actions,
 * and leaves out the digest and Modified; `isDeleting(name)` says whether that image's
 * delete runs.
 */
export default function ContainerImageRows({ group, isDeleting, ...rowProps }) {
  const [image, ...others] = group.versions;
  if (others.length > 0) return <RepositoryRows group={group} isDeleting={isDeleting} {...rowProps} />;
  return <ImageRow image={image} deleting={isDeleting(image.name)} {...rowProps} />;
}
