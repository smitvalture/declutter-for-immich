import { Icon } from './Icon.tsx';

/** Material snackbar: info messages time out (the caller clears them); errors stay until dismissed. `raised` lifts it above a floating button. */
export function Snackbar({ message, error, raised = false, onDismiss }: { message: string; error: boolean; raised?: boolean; onDismiss: () => void }) {
  if (!message) return null;
  return (
    <div className={`snackbar${error ? ' snackbar-error' : ''}${raised ? ' snackbar-raised' : ''}`} role={error ? 'alert' : 'status'}>
      <span>{message}</span>
      {error && <button type="button" className="icon-btn snack-close" aria-label="Dismiss" onClick={onDismiss}><Icon name="close" size={20} /></button>}
    </div>
  );
}
