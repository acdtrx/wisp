import { awaitJob } from './backgroundJobsStore.js';

/**
 * How a command runs, made over the job wait so a test can stand in for it: `fn` sends
 * the command and resolves with its ack. With `job`, `onAck` gets the ack (the job's id,
 * for a view of its progress) and the command ends as its job does. Nothing waits for a
 * stream frame: the screen follows the stream.
 *
 * @param {{ awaitJob: (jobId: string) => Promise<unknown> }} deps
 */
export function createRunCommand({ awaitJob: waitForJob }) {
  /**
   * @template T
   * @param {() => Promise<T>} fn
   * @param {{ job?: boolean, onAck?: (ack: any) => void }} [options]
   * @returns {Promise<T>} the answer (a job's result), or the command's error
   */
  return async function runCommand(fn, { job = false, onAck } = {}) {
    const ack = await fn();
    if (!job) return ack;
    onAck?.(ack);
    return waitForJob(ack.jobId);
  };
}

export const runCommand = createRunCommand({ awaitJob });
