// Over-the-air updates without closing the app by hand (plain TypeScript, so the root test runner covers it).
// expo-updates on its own checks only when the app starts from scratch, which Android rarely does: the app stays in
// memory for days. So: check whenever the app comes to the front, download quietly, then ask: restart now, or
// later (it restarts by itself once the app is left, so it's in place when you come back).

export const CHECK_EVERY_MS = 30 * 60_000; // coming back every few seconds needn't ask Expo every time

type Updates = {
  checkForUpdateAsync(): Promise<{ isAvailable: boolean }>;
  fetchUpdateAsync(): Promise<{ isNew: boolean }>;
  reloadAsync(): Promise<void>;
};

export function createAutoUpdate(updates: Updates, now: () => number = Date.now) {
  let lastCheck = -Infinity, ready = false, checking = false;
  return {
    /** The app is in front (or just opened): fetch a new update if there is one. True once, when one has just arrived
     * (time to ask). Never restarts by itself here: you may be mid-swipe. */
    async onActive(): Promise<boolean> {
      if (ready || checking || now() - lastCheck < CHECK_EVERY_MS) return false;
      checking = true; lastCheck = now();
      try {
        ready = (await updates.checkForUpdateAsync()).isAvailable && (await updates.fetchUpdateAsync()).isNew;
      } catch { /* offline, or Expo unreachable: try again next time */ } finally { checking = false; }
      return ready;
    },
    /** "Restart" in the prompt, or the app was left: restart on the downloaded update, if there is one. */
    restart(): void {
      if (ready) updates.reloadAsync().catch(() => {});
    },
  };
}
