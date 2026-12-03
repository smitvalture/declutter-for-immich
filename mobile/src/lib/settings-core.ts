// Settings actions: plain TypeScript (no React Native), tested by the root runner.
import type { Person } from '../../../server/auth.ts';
import type { Times } from '../../../server/schedule.ts';
import { timeToSave } from '../../../shared/reminder.ts';
import { ApiError, type Api } from './api-core.ts';

/** Let someone use Declutter, or not (admin). A refusal (yourself, not admin) comes back as the server's reason. */
export async function setEnabled(api: Api, id: string, enabled: boolean): Promise<{ items: Person[] } | { error: string }> {
  try {
    return await api.post<{ items: Person[] }>(`/api/admin/people/${encodeURIComponent(id)}`, { enabled });
  } catch (e) {
    if (e instanceof ApiError && (e.status === 400 || e.status === 403 || e.status === 404)) return { error: e.message };
    throw e;
  }
}

/** Saves a daily time (admin) when it is complete and changed; null when there's nothing to save. */
export async function saveTime(api: Api, key: keyof Times, value: string, saved: string): Promise<Times | null> {
  const v = timeToSave(value, saved);
  return v ? api.post<Times>('/api/settings', { [key]: v }) : null;
}
