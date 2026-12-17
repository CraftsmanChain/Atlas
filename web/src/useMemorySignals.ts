import { useEffect, useState } from 'react';
import { fetchJSON } from './progressiveLoading';
import type { RtEvent } from './HardwareHealth';

export function useMemorySignals(latestMemory: boolean, reload = 0) {
  const [monitor, setMonitor] = useState<{ events: RtEvent[]; last_run?: string; incomplete?: boolean }>();
  useEffect(() => {
    if (!latestMemory) return;
    const controller = new AbortController();
    const refresh = () => fetchJSON('/api/v1/hardware/memory/rt-events?hours=24', controller.signal)
      .then(body => {
        if (!controller.signal.aborted) setMonitor({ events: body.events || [], last_run: body.last_run,
          incomplete: !!body.last_error || body.enabled === false || !body.last_run });
      }).catch(() => {
        if (!controller.signal.aborted) setMonitor(last => ({ events: last?.events || [], incomplete: true }));
      });
    void refresh();
    const timer = window.setInterval(refresh, 300_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [latestMemory, reload]);

  return monitor;
}
