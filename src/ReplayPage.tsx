// XuShuxi — a standalone replay reads one record, without opening the training session.
import { useEffect, useState } from 'react';
import { Icon } from './Icons.tsx';
import { Lab } from './Lab.tsx';
import { readHistoryDetail, readSharedReplay } from './history.ts';
import { useRefs } from './useReferences.ts';
import type { Result } from './training.ts';

function RecordedReplay({ record, shareUrl }: { record: Result; shareUrl?: string }) {
  const search = useRefs(record.question, true);
  return <Lab question={record.question} result={record} results={search.ref} busy={search.busy}
    error={search.error} retry={search.retry} shareUrl={shareUrl} showActualFirst />;
}

export function ReplayPage({ id, token }: { id: string | null; token: string | null }) {
  const [record, setRecord] = useState<Result>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState<'missing' | 'unavailable'>();
  useEffect(() => {
    if (!token && !id) return;
    const controller = new AbortController();
    setError(undefined);
    const replay = id ? readHistoryDetail({ id }, controller.signal) : readSharedReplay(token!, controller.signal);
    void replay.then(row => {
      if (!controller.signal.aborted) setRecord(row);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure?.status === 404 ? 'missing' : 'unavailable');
    });
    return () => controller.abort();
  }, [attempt, id, token]);

  return <div className="app-shell">
    <header className="studio-header">
      <div className="brand"><span className="brand-mark"><Icon name="cube" size={17} /></span>
        <span><b>Cross Lab</b><small>训练回放</small></span></div>
      {record && <span className="muted mono">{new Date(record.date).toLocaleString('zh-CN')}</span>}
    </header>
    <main>{record ? <RecordedReplay record={record} shareUrl={token ? window.location.origin + window.location.pathname : undefined} /> : <div className="card empty-state" role="status">
      <b>{(!id && !token) || error === 'missing' ? '未找到这条回放，记录可能已删除或还未同步。' :
        error === 'unavailable' ? '暂时无法读取回放。' : '正在读取回放…'}</b>
      {error === 'unavailable' && <button type="button" className="btn secondary" onClick={() => retry(n => n + 1)}>重试</button>}
    </div>}</main>
  </div>;
}
