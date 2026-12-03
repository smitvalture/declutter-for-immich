import { createRoot } from 'react-dom/client';
import { Gate } from './Gate.tsx';
import { watch401 } from './session.ts';
import './style.css';

window.fetch = watch401(window.fetch.bind(window), () => location.reload());

createRoot(document.getElementById('root')!).render(<Gate />);

// Only for the daily reminder (push); it caches nothing.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {}); // reminders sync after sign-in (Gate)
