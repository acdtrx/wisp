import { useContext } from 'react';

import Modal from './Modal.jsx';
import Button from './Button.jsx';
import { WorkloadBusyContext } from './workloadBusy.js';

/**
 * The confirm of a destructive or weighty action (docs/FRONTEND-RULES.md, Confirmation
 * and alert dialogs). Over a workload's page its button is off, saying why, while a job
 * holds the workload.
 */
export default function ConfirmDialog({
  open,
  title,
  message,
  children,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  onConfirm,
  onCancel,
}) {
  const held = useContext(WorkloadBusyContext);
  return (
    <Modal
      open={open}
      onClose={onCancel}
      ariaLabel={typeof title === 'string' ? title : undefined}
      size="sm"
      bodyPadding="none"
    >
      <div className="p-6">
        {title && <h3 className="text-sm font-semibold text-text-primary">{title}</h3>}
        {children != null ? (
          <div className={`${title ? 'mt-2 ' : ''}text-sm text-text-secondary`}>{children}</div>
        ) : message ? (
          <p className={`${title ? 'mt-2 ' : ''}text-sm text-text-secondary`}>{message}</p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={onCancel}>{cancelLabel}</Button>
          {/* The danger fill inverts its label in dark (the variant's dark:text-surface):
              white on the lifted coral falls under 3:1. */}
          <Button variant={variant === 'primary' ? 'primary' : 'danger'} onClick={onConfirm} disabled={!!held} title={held ?? undefined}>{confirmLabel}</Button>
        </div>
      </div>
    </Modal>
  );
}
