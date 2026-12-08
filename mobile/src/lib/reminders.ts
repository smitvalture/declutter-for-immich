// The daily reminder as a local notification (no paid Apple account needed): planned from /api/new-since on every
// app open and by a background task, with the rule in reminder-core.ts.
import * as BackgroundTask from 'expo-background-task';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';

import { nudgeText } from '../../../shared/reminder.ts';
import { createApi, type Api } from './api-core';
import { prefs } from './prefs';
import { syncQuickReview } from './quick-sync';
import { plan, seqFor, turnedOn } from './reminder-core';
import { readStoredSession } from './session';
import { uploadsToShow } from './share-uploads-core';
import { localDay, wrappedNoticeAt } from './wrapped-notice-core';
import { showStats } from './widget';

export const REMINDER_TASK = 'declutter-reminder';
const NOTIFICATION_ID = 'declutter-daily-reminder'; // one fixed id: scheduling again replaces it, never adds a second
type NewSince = { cards: number; bytes: number; upTo: number };

// Shown as a banner even while the app is open (the test reminder, or a reminder arriving mid-review).
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

// iOS decides when this runs (stale counts are fine); it re-plans with the stored sign-in.
TaskManager.defineTask(REMINDER_TASK, async () => {
  console.log('Declutter: background reminder check'); // visible in adb logcat / Console: shows the task ran
  try {
    const s = await readStoredSession();
    if (!s) return BackgroundTask.BackgroundTaskResult.Success;
    const api = createApi({ server: s.server, token: s.token, onSignedOut: () => {} });
    if (prefs.getReminderOn()) await checkReminders(api);
    await checkShareUploads(api).catch(() => {}); // an older server without it: nothing to say
    await syncQuickReview(api, s.server, s.token).catch(() => {}); // the Quick review widget's taps first, so the count below includes them
    showStats(await api.get<{ cards: number; freedBytes: number }>('/api/stats')); // the home-screen widget, while we're here
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

const channel = () => (Platform.OS === 'android'
  ? Notifications.setNotificationChannelAsync('reminders', { name: 'Daily reminder', importance: AndroidImportance.DEFAULT }).then(() => {})
  : Promise.resolve());

export const reminderOn = (): boolean => prefs.getReminderOn();

/** Asks permission, then reminds only about suggestions added from now on. */
export async function turnRemindersOn(api: Api): Promise<'on' | 'denied'> {
  if (!(await Notifications.requestPermissionsAsync()).granted) return 'denied';
  await channel();
  const now = await api.get<NewSince>('/api/new-since?seq=0');
  prefs.setReminderState(turnedOn(now.upTo));
  prefs.setReminderOn(true);
  await BackgroundTask.registerTaskAsync(REMINDER_TASK, { minimumInterval: 60 }).catch(() => {});
  await checkReminders(api).catch(() => {}); // on is on: the next app open plans it if this check fails
  return 'on';
}

export async function turnRemindersOff(): Promise<void> {
  await cancelScheduled();
  await Notifications.cancelScheduledNotificationAsync(WRAPPED_ID).catch(() => {});
  prefs.setReminderOn(false);
  prefs.setReminderState(null);
  prefs.setUploadsSeen(null); // back on later: only uploads from then on, not the ones from the break
  await BackgroundTask.unregisterTaskAsync(REMINDER_TASK).catch(() => {});
}

const cancelScheduled = () => Notifications.cancelScheduledNotificationAsync(NOTIFICATION_ID).catch(() => {});

/** Re-plans the next reminder: schedules it (replacing the last one) when something is new, else cancels it. */
export async function checkReminders(api: Api): Promise<void> {
  if (!prefs.getReminderOn()) return;
  const state = prefs.getReminderState() ?? turnedOn((await api.get<NewSince>('/api/new-since?seq=0')).upTo);
  const now = new Date();
  const [{ remindAt }, reply] = await Promise.all([
    api.get<{ remindAt: string }>('/api/settings'),
    api.get<NewSince>(`/api/new-since?seq=${seqFor(state, now)}`),
  ]);
  const stillScheduled = (await Notifications.getAllScheduledNotificationsAsync()).some((n) => n.identifier === NOTIFICATION_ID);
  const r = plan(state, reply, remindAt, now, stillScheduled);
  if (r.keep || !prefs.getReminderOn()) return; // late but on its way / turned off while this check waited // turned off (or signed out) while this check was waiting on the server
  await cancelScheduled();
  if (r.notify) {
    await Notifications.scheduleNotificationAsync({
      identifier: NOTIFICATION_ID,
      content: { title: 'Declutter', body: r.notify.body },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: r.notify.at, ...(Platform.OS === 'android' && { channelId: 'reminders' }) },
    });
  }
  prefs.setReminderState(r.state);
}

/**
 * Photos family added through a share since the last check: one notification per album and sender, straight away.
 * Only while notifications are on; the first check just notes where things stand.
 */
export async function checkShareUploads(api: Api): Promise<void> {
  if (!prefs.getReminderOn()) return;
  const r = uploadsToShow(prefs.getUploadsSeen(), await api.get(`/api/share-uploads?after=${prefs.getUploadsSeen() ?? 0}`));
  if (!prefs.getReminderOn()) return; // turned off while this check waited
  if (r.show.length && Platform.OS === 'android') await Notifications.setNotificationChannelAsync('uploads', { name: 'Family uploads', importance: AndroidImportance.DEFAULT });
  for (const body of r.show) {
    await Notifications.scheduleNotificationAsync({ content: { title: 'Declutter', body }, trigger: Platform.OS === 'android' ? { channelId: 'uploads' } : null });
  }
  prefs.setUploadsSeen(r.seen);
}

const WRAPPED_ID = 'declutter-wrapped';

/**
 * From 1 to 25 December (reminders on, at most once a day): plans "Your <year> in photos is ready" for 26 Dec 9 AM, but
 * only if this library will have one; else cancels it. A failed check still counts for the day (no retry storm).
 */
export async function planWrappedNotice(api: Api): Promise<void> {
  const now = new Date(), at = wrappedNoticeAt(now), today = localDay(now);
  if (!prefs.getReminderOn() || !at || prefs.getWrappedChecked() === today) return;
  prefs.setWrappedChecked(today);
  const w = await api.get<{ available: boolean; year?: number }>('/api/wrapped?preview=1', { timeoutMs: 60_000 });
  if (!w.available || !prefs.getReminderOn()) { await Notifications.cancelScheduledNotificationAsync(WRAPPED_ID).catch(() => {}); return; }
  await channel();
  await Notifications.scheduleNotificationAsync({
    identifier: WRAPPED_ID,
    content: { title: 'Declutter', body: `Your ${w.year} in photos is ready`, data: { url: '/wrapped' } },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, ...(Platform.OS === 'android' && { channelId: 'reminders' }) },
  });
}

/** Shows a reminder now, with today's text; returns that text. */
export async function sendTestReminder(api: Api): Promise<string> {
  const state = prefs.getReminderState() ?? turnedOn(0);
  const reply = await api.get<NewSince>(`/api/new-since?seq=${seqFor(state, new Date())}`);
  const waiting = reply.cards ? 0 : (await api.get<{ cards: number }>('/api/stats')).cards;
  const body = reply.cards ? nudgeText(reply.cards, reply.bytes) : `Nothing new. ${waiting} card${waiting === 1 ? '' : 's'} waiting for review.`; // the web push's words
  await channel();
  await Notifications.scheduleNotificationAsync({ content: { title: 'Declutter', body }, trigger: Platform.OS === 'android' ? { channelId: 'reminders' } : null });
  return body;
}
