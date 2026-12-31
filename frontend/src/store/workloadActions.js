/**
 * Each workload's busy and error state for the workload stores (workloadStore.js), pure so
 * it can be tested. An icon change is busy in a slot of its own (`iconChanges`), apart from
 * the header action in flight (`actions`), since it has its own control; both fail into the
 * workload's one error (`errors`).
 */

export function withError(errors, name, message) {
  return { ...errors, [name]: message };
}

export function withoutError(errors, name) {
  if (!(name in errors)) return errors;
  const next = { ...errors };
  delete next[name];
  return next;
}

/** The errors without those of workloads no longer listed (deleted). */
export function withoutErrorsOfVanished(errors, names) {
  let next = null;
  for (const name of Object.keys(errors)) {
    if (names.has(name)) continue;
    next ??= { ...errors };
    delete next[name];
  }
  return next ?? errors;
}

/** The errors with workload `from`'s moved to `to` (a rename: the workload still
 *  exists, so its undismissed error stays with it). */
export function withErrorsRenamed(errors, from, to) {
  if (!(from in errors) || from === to) return errors;
  return withError(withoutError(errors, from), to, errors[from]);
}

/** `slot` with `name` set to `value` (or removed, for null). */
export function withEntry(slot, name, value) {
  const next = { ...slot };
  if (value != null) next[name] = value;
  else delete next[name];
  return next;
}
