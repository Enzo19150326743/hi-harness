type Release = () => void;
type Waiter = (release?: Release) => void;

// Running tools cannot safely be preempted. Leave one place for a human
// even when a burst of scheduled work arrives before the first chat message.
export function createAdmission(limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError('invalid_max_concurrent_runs');
  const backgroundLimit = Math.max(1, limit - 1);
  const interactive = new Set<Waiter>();
  const background = new Set<Waiter>();
  let active = 0;
  let backgroundActive = 0;
  let burst = 0;

  function drain() {
    while (active < limit) {
      const canStartBackground = background.size > 0 && backgroundActive < backgroundLimit;
      const user = interactive.size > 0 && (!canStartBackground || burst < 3);
      if (!user && !canStartBackground) return;
      const queue = user ? interactive : background;
      burst = user && background.size ? Math.min(3, burst + 1) : 0;
      active++;
      if (!user) backgroundActive++;
      const grant = queue.values().next().value!;
      grant(() => {
        active--;
        if (!user) backgroundActive--;
        drain();
      });
    }
  }

  return {
    acquire(priority: 'interactive' | 'background', signal: AbortSignal) {
      const queue = priority === 'interactive' ? interactive : background;
      return new Promise<Release | undefined>((resolve) => {
        const cancel = () => complete();
        const complete: Waiter = (release) => {
          signal.removeEventListener('abort', cancel);
          queue.delete(complete);
          if (!background.size) burst = 0;
          resolve(release);
        };
        if (signal.aborted) return cancel();
        queue.add(complete);
        signal.addEventListener('abort', cancel, { once: true });
        drain();
      });
    },
  };
}
