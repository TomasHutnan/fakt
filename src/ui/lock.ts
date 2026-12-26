import { useEffect, useState } from "preact/hooks";

/** Answer buttons rest this long after each step, so a double tap cannot answer the next one too. */
export const STEP_LOCK_MS = 300;

/** True for a moment after `step` changes. */
export function useStepLock(step: number): boolean {
  const [open, setOpen] = useState(step);
  useEffect(() => {
    if (open === step) return;
    const t = setTimeout(() => setOpen(step), STEP_LOCK_MS);
    return () => clearTimeout(t);
  }, [step, open]);
  return open !== step;
}
