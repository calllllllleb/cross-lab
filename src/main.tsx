// XuShuxi
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ReplayPage } from './ReplayPage.tsx';
import { replayIdFromPath, shareTokenFromPath } from './replayLink.ts';
import './styles.css';

const pathname = window.location.pathname;
createRoot(document.getElementById('root')!).render(pathname.startsWith('/replay/') || pathname.startsWith('/s/')
  ? <ReplayPage id={replayIdFromPath(pathname)} token={shareTokenFromPath(pathname)} /> : <App />);
