// XuShuxi — route search shared by training and standalone replay.
import { useEffect, useRef, useState } from 'react';
import type { buildPersonalMoveModel } from './moveModel.ts';
import { RouteSearch, type CrossReferences } from './solver.ts';
import type { Question } from './training.ts';

export function useRefs({ scramble, mode }: Question, enabled: boolean, moveModel?: ReturnType<typeof buildPersonalMoveModel>) {
  const service = useRef<RouteSearch | null>(null);
  const [run, retry] = useState(0);
  const key = scramble.join(' ') + '#' + run + (moveModel?.ready ? '#p' : '');
  const [data, setData] = useState<{ key: string; ref: CrossReferences | null; busy: boolean; error: string }>();
  useEffect(() => {
    if (!enabled || mode === 'Full') return;
    const ctrl = new AbortController();
    service.current ??= new RouteSearch();
    setData({ key, ref: null, busy: true, error: '' });
    const search = service.current.search(scramble, ctrl.signal, ref => {
      if (!ctrl.signal.aborted) setData({ key, ref, busy: true, error: '' });
    }, moveModel);
    search.then(() => {
      if (!ctrl.signal.aborted) setData(d => d && { ...d, busy: false });
    }).catch(() => {
      if (!ctrl.signal.aborted) setData(d => ({ key, ref: d?.ref ?? null, busy: false,
        error: '求解器不可用，请重新搜索。' }));
    });
    return () => ctrl.abort();
  }, [key, scramble, mode, enabled, moveModel]);
  useEffect(() => () => service.current?.close(), []);
  return { ref: data?.key === key ? data.ref : null, busy: data?.key !== key || data.busy,
    error: data?.key === key ? data.error : '', retry: () => retry(n => n + 1) };
}
