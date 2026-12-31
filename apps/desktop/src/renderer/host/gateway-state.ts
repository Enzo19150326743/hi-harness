import { useEffect, useState, useCallback, useSyncExternalStore } from 'react';
import type { GatewayStatus } from '@hi-harness/contracts';
import { desktopBridge } from './desktop-bridge.js';
import { gatewayRequest, runtimeConnection } from './chat-client.js';

declare global {
  interface Window {
    __hhRemoteGateway?: boolean;
  }
}
export function remoteGateway() {
  return typeof window !== 'undefined' && window.__hhRemoteGateway === true;
}
export type GatewayListItem = {
  id: string;
  name: string;
  url: string;
  agentId?: string;
  isActive: boolean;
};
export type GatewayListPayload = {
  activeId: string;
  activeName: string;
  activeUrl: string;
  hasLocalRuntime: boolean;
  items: GatewayListItem[];
};
export type GatewayTestResult = {
  ok: boolean;
  latencyMs?: number;
  statusCode?: number;
  error?: string;
  status?: GatewayStatus & {
    codexReady?: boolean;
    antigravityReady?: boolean;
    codex?: boolean;
    antigravity?: boolean;
    loginRequired?: boolean;
    modelsConfigured?: boolean;
  };
};
export async function selectGateway(
  id: string,
  list: GatewayListPayload,
  confirmDraft: () => Promise<boolean>,
  signal?: AbortSignal,
) {
  const bridge = desktopBridge();
  if (!bridge) throw Error('unavailable');
  const item = list.items.find((it) => it.id === id);
  if (item && id !== 'connection') {
    const result = (await bridge.postMessage({
      method: 'gatewayTest',
      quick: true,
      id,
      url: item.url,
    })) as GatewayTestResult;
    if (!result.ok) throw Error(result.error);
  }
  signal?.throwIfAborted();
  if (!(await confirmDraft())) return false;
  signal?.throwIfAborted();
  const result = (await bridge.postMessage({ method: 'gatewaySelect', id })) as {
    switched?: boolean;
  };
  if (!result.switched) throw Error('unavailable');
  return true;
}
export function useGateway() {
  const bridge = desktopBridge();
  const [list, setList] = useState<GatewayListPayload>();
  const [status, setStatus] = useState<GatewayStatus>();
  const [syncLatency, setSyncLatency] = useState<number>();
  const [latency, setLatency] = useState<number>();
  const [failed, setFailed] = useState(false);
  const [tick, refresh] = useState(0);
  const retry = useCallback(() => refresh((i) => i + 1), []);
  const connection = useSyncExternalStore(
    runtimeConnection.subscribe,
    runtimeConnection.getSnapshot,
  );
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    const read = () => {
      void bridge
        .postMessage({ method: 'gatewayList' })
        .then((value) => {
          if (alive) setList(value as GatewayListPayload);
        })
        .catch(() => {
          if (alive) setList(undefined);
        });
    };
    read();
    window.addEventListener('hh-gateways-changed', read);
    return () => {
      alive = false;
      window.removeEventListener('hh-gateways-changed', read);
    };
  }, [bridge, tick]);
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    let timer: number;
    const measured = (event: Event) => setSyncLatency((event as CustomEvent<number>).detail);
    window.addEventListener('hh-sync-latency', measured);
    async function probe() {
      setSyncLatency(undefined);
      runtimeConnection.ping();
      const start = performance.now();
      try {
        const next = (await gatewayRequest('/v1/status', 'GET')) as GatewayStatus;
        if (!alive) return;
        if (next.protocolVersion !== 1) throw Error('invalid_protocol');
        setStatus(next);
        setFailed(false);
        setLatency(Math.round(performance.now() - start));
      } catch {
        if (alive) {
          setStatus(undefined);
          setFailed(true);
          setLatency(undefined);
        }
      }
      if (alive) timer = window.setTimeout(() => void probe(), 30000);
    }
    void probe();
    return () => {
      alive = false;
      window.removeEventListener('hh-sync-latency', measured);
      window.clearTimeout(timer);
    };
  }, [bridge, tick, connection.revision, connection.reconnecting]);
  useEffect(() => {
    const resume = () => {
      runtimeConnection.reconnect();
      retry();
    };
    window.addEventListener('online', resume);
    window.addEventListener('hh-wake', resume);
    return () => {
      window.removeEventListener('online', resume);
      window.removeEventListener('hh-wake', resume);
    };
  }, [retry]);
  return {
    list,
    status,
    latency,
    syncLatency,
    retry,
    remote:
      remoteGateway() ||
      status?.runtimeMode === 'remote' ||
      Boolean(list && list.activeId !== 'local' && list.activeId !== 'connection'),
    offline: failed || connection.reconnecting,
    online: !failed && runtimeConnection.isConnected() && !!status,
  };
}
