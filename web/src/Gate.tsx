import { useEffect, useState, type FormEvent } from 'react';
import { App } from './App.tsx';
import { Icon } from './Icon.tsx';
import { syncReminder } from './push.ts';
import { session } from './session.ts';

export type Me = { name: string; isAdmin: boolean; enabled: boolean };

export const signOut = () =>
  fetch('/api/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).finally(() => location.reload());

/** Who is signed in decides what opens: the sign-in screen, the waiting screen, or their own Declutter. */
export function Gate() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => { fetch('/api/me').then((r) => (r.ok ? r.json() : null)).then(setMe).catch(() => setMe(null)); }, []);
  const on = !!me?.enabled;
  useEffect(() => {
    session.signedIn = on;
    if (on) navigator.serviceWorker?.ready.then(() => syncReminder()).catch(() => {}); // only once signed in: else a 401
  }, [on]);
  if (me === undefined) return null;
  if (!me) return <SignIn onSignedIn={setMe} />;
  if (!me.enabled) {
    return (
      <main className="gate">
        <div className="empty-icon"><Icon name="bell" size={32} /></div>
        <h1>Hi {me.name}</h1>
        <p>Your account is ready. Ask the admin to turn on Declutter for you, then check again.</p>
        <button className="act act-keep" onClick={() => location.reload()}>Check again</button>
        <button className="text-btn" onClick={signOut}>Sign out</button>
      </main>
    );
  }
  return <App me={me} />;
}

function SignIn({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError('');
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: f.get('email'), password: f.get('password') }) });
      const body = await r.json().catch(() => ({}));
      if (r.ok) return onSignedIn(body);
      setError(r.status === 502 ? 'Can’t reach Immich right now. Try again in a moment.' : body.error ?? `Couldn’t sign in (error ${r.status}).`);
    } catch { setError('Can’t reach Declutter right now.'); } finally { setBusy(false); }
  };
  return (
    <main className="gate">
      <h1>Declutter</h1>
      <p>Sign in with your Immich account.</p>
      <form onSubmit={submit}>
        <label>Email<input name="email" type="email" autoComplete="username" required autoFocus /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <p className="gate-error" role="alert">{error}</p>}
        <button className="act act-keep" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
