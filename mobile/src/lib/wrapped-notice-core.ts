// When to tell this phone that its year in photos is ready (pure, so it can be tested).

/** From 1 to 25 December: 26 December, 9 AM, on the phone's clock. Any other day: nothing to plan. */
export function wrappedNoticeAt(now: Date): Date | null {
  return now.getMonth() === 11 && now.getDate() <= 25 ? new Date(now.getFullYear(), 11, 26, 9) : null;
}

/** The phone's local 'YYYY-MM-DD' (the notice is checked at most once a day). */
export const localDay = (now: Date): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
