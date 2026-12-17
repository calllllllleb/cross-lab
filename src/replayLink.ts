// XuShuxi — stable record URLs also work when opened outside the training app.
const replayId = /^[A-Za-z0-9_-]{1,128}$/;
const prefix = '/replay/';

export function replayIdFromPath(pathname: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  const id = pathname.slice(prefix.length);
  return replayId.test(id) ? id : null;
}

export function replayUrl(origin: string, id: string) {
  return new URL(prefix + encodeURIComponent(id), origin).href;
}

export function shareTokenFromPath(pathname: string): string | null {
  return /^\/s\/([A-Za-z0-9_-]{32})$/.exec(pathname)?.[1] ?? null;
}
