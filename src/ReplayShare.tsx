// XuShuxi — creating a public share is explicit, and copies reuse the same URL.
import { useState } from 'react';
import { createReplayShare } from './history.ts';

export function ReplayShare({ id, sharedUrl }: { id: string; sharedUrl?: string }) {
  const [copy, setCopy] = useState<{ id: string; url: string; copied: boolean }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const current = copy?.id === id ? copy : undefined;
  async function share() {
    setError('');
    let url = sharedUrl ?? current?.url;
    if (!url) {
      setLoading(true);
      try { url = await createReplayShare(id); }
      catch (failure) {
        setError(failure instanceof Error ? failure.message : '无法生成分享链接。');
        return;
      } finally { setLoading(false); }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopy({ id, url, copied: true });
    } catch {
      setCopy({ id, url, copied: false });
    }
  }
  return <div className="replay-share">
    <button type="button" className="btn secondary sm" disabled={loading} onClick={() => void share()}>
      {current?.copied ? '分享链接已复制' : loading ? '正在生成…' : '复制分享链接'}
    </button>
    {current && !current.copied && <input key={current.url} className="replay-share-url"
      aria-label="分享链接" readOnly value={current.url} autoFocus onFocus={e => e.currentTarget.select()} />}
    {error && <span role="status" className="error-text">{error}</span>}
  </div>;
}
