import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { DarkTheme, router, Stack, ThemeProvider } from 'expo-router';
import * as Notifications from 'expo-notifications';
import * as QuickActions from 'expo-quick-actions';
import * as SplashScreen from 'expo-splash-screen';
import * as Updates from 'expo-updates';
import { useEffect } from 'react';
import { Alert, AppState } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { checkReminders, checkShareUploads, planWrappedNotice, turnRemindersOff } from '@/lib/reminders'; // (index.ts loads it first, for the background task)
import { clearQuickReview, syncQuickReview } from '@/lib/quick-sync';
import { SessionProvider, useSession } from '@/lib/session';
import { createAutoUpdate } from '@/lib/update-core';
import { markQueueChanged } from '@/lib/use-review';

SplashScreen.preventAutoHideAsync();
const queryClient = new QueryClient();

/** Who sees what: Sign-in without a token, Waiting until the admin turns you on (or the server is unreachable), else the tabs. */
function Routes() {
  const { ready, token, me, offline, api, server } = useSession();
  const qc = useQueryClient();
  const deciding = !ready || (!!token && !me && !offline); // keep the splash while we find out
  useEffect(() => { if (!deciding) SplashScreen.hideAsync(); }, [deciding]);
  const inside = !!token && me?.enabled === true;
  // Signed out (or the session ended): this phone's reminder belongs to that account; stop it.
  useEffect(() => {
    if (ready && !token) { turnRemindersOff().catch(() => {}); QuickActions.setItems([]).catch(() => {}); clearQuickReview(); } // and the app-icon shortcuts and Quick review widget
  }, [ready, token]);
  // Whenever the app comes to the front: re-plan the daily reminder (only if reminders are on), and send the Quick
  // review widget's taps and refill it.
  useEffect(() => {
    if (!inside || !api || !server || !token) return;
    const refresh = () => { checkReminders(api).catch(() => {}); planWrappedNotice(api).catch(() => {}); checkShareUploads(api).catch(() => {}); syncQuickReview(api, server, token).then((sent) => {
        if (!sent) return; // the widget's decisions are in: Review reloads when next shown, the counts refetch
        markQueueChanged(); qc.invalidateQueries({ queryKey: ['stats'] }); qc.invalidateQueries({ queryKey: ['categories'] });
      }).catch(() => {});
    };
    refresh();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') refresh(); });
    return () => sub.remove();
  }, [inside, api, server, token, qc]);
  // The 26 December notification opens the year in photos.
  const tapped = Notifications.useLastNotificationResponse();
  useEffect(() => {
    if (!inside || tapped?.notification.request.content.data?.url !== '/wrapped') return;
    router.push('/wrapped');
    Notifications.clearLastNotificationResponseAsync().catch(() => {});
  }, [inside, tapped]);
  if (deciding) return null;
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={inside}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="wrapped" options={{ presentation: 'fullScreenModal', animation: 'fade' }} />
      </Stack.Protected>
      <Stack.Protected guard={!!token && !inside}>
        <Stack.Screen name="waiting" />
      </Stack.Protected>
      <Stack.Protected guard={!token}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
    </Stack>
  );
}

/** New versions arrive while the app is open: ask to restart now, else restart once the app is left. */
function useAutoUpdate() {
  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return;
    const u = createAutoUpdate(Updates);
    const front = () => u.onActive().then((arrived) => {
      if (arrived) Alert.alert('Update ready', 'Restart Declutter to use the new version? What you’ve decided is already saved. Later: it updates by itself after you leave the app.',
        [{ text: 'Later', style: 'cancel' }, { text: 'Restart', onPress: u.restart }]);
    });
    front();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') front(); else if (st === 'background') u.restart(); });
    return () => sub.remove();
  }, []);
}

export default function RootLayout() {
  useAutoUpdate();
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <ThemeProvider value={DarkTheme}>
            <Routes />
          </ThemeProvider>
        </SessionProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
