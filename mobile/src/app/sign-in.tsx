import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, Text as RNText, TextInput as RNTextInput, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, checkServer, normalizeServer } from '@/lib/api-core';
import { useSession } from '@/lib/session';

const mark = require('@/assets/images/mark.png'); // the app icon's photo-and-tick mark, 4:5, transparent

type Check = { url: string; result: 'checking' | 'ok' | 'not-declutter' | 'unreachable' };
const SERVER_PROBLEM = { 'not-declutter': 'That address isn’t a Declutter server.', unreachable: 'Can’t reach that address. Is your VPN or Tailscale on?' };

/** The form both looks share. The server is checked as soon as you leave its field, so "Connected" shows before you type a password. */
function useSignInForm() {
  const { signIn, tryDemo, server } = useSession(); // the address typed before stays (after Sign out or being signed out)
  const [address, setAddress] = useState(server ?? '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [check, setCheck] = useState<Check | null>(server ? { url: server, result: 'checking' } : null); // a saved address is checked on open
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const answer = (url: string) => (result: Awaited<ReturnType<typeof checkServer>>) => {
    setCheck((c) => (c?.url === url ? { url, result } : c)); // ignore a stale answer for an address since changed
    return result;
  };
  const verify = (url: string) => { setCheck({ url, result: 'checking' }); return checkServer(url).then(answer(url)); };
  const checkAddress = () => {
    const s = normalizeServer(address);
    if ('error' in s) { if (address.trim()) setError(s.error); return; }
    setError('');
    if (check?.url !== s.url) verify(s.url);
  };
  useEffect(() => { if (server) checkServer(server).then(answer(server)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    const s = normalizeServer(address);
    if ('error' in s) return setError(s.error);
    if (!email.trim() || !password) return setError('Enter your Immich email and password.');
    setBusy(true); setError('');
    try {
      const found = check?.url === s.url && check.result === 'ok' ? 'ok' : await verify(s.url);
      if (found !== 'ok') return; // the problem shows under the address
      await signIn(s.url, email, password);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Couldn’t sign in. Try again.');
    } finally { setBusy(false); }
  };

  const current = normalizeServer(address);
  const status = check && 'url' in current && check.url === current.url ? check.result : null;
  return { server, setAddress, setEmail, setPassword, checkAddress, submit, status, error, busy, tryDemo };
}
type Form = ReturnType<typeof useSignInForm>;

/** Sign in with the Immich account, on the Declutter server typed once here (nothing is built into the app). */
export default function SignIn() {
  const form = useSignInForm();
  return <GlassSignIn form={form} />;
}

// One glass panel over a wall of photo-coloured tiles (design A, with B's "Connected" chip), the same on both phones.
const TILE_COLORS = ['#f6c27a,#d9734e', '#5ab3c4,#1f5f74', '#9bc27b,#3f6b3a', '#e6a3b8,#8a4b6b', '#c9d3e0,#6f7f96', '#f2d27e,#b6852f', '#7aa7e8,#2e4f8f', '#d98c6a,#7a3e2b'];
const label = { color: 'rgba(235,235,245,0.6)', fontSize: 12, fontWeight: '600' } as const;
const field = { color: '#f5f5f7', fontSize: 17, paddingVertical: 2, paddingHorizontal: 0 } as const; // no Android inner padding
const row = { paddingHorizontal: 18, paddingVertical: 11, gap: 3 } as const;
// Android and iOS before 26 have no Liquid Glass (GlassView is a plain view): a frosted tint keeps the panel readable.
const glassTint = isLiquidGlassAvailable() ? {} : { backgroundColor: 'rgba(255,255,255,0.12)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.22)' };
const hairline = { height: 1, marginLeft: 18, backgroundColor: 'rgba(255,255,255,0.14)' } as const;

function GlassSignIn({ form }: { form: Form }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tile = (width + 80 - 18) / 4;
  return (
    <View style={{ flex: 1, backgroundColor: '#0b0c0e' }}>
      <View pointerEvents="none" style={{ position: 'absolute', inset: -40, flexDirection: 'row', flexWrap: 'wrap', gap: 6, transform: [{ rotate: '-8deg' }, { scale: 1.15 }], opacity: 0.85 }}>
        {Array.from({ length: 28 }, (_, i) => (
          // ponytail: explicit height; aspectRatio in a wrapping row collapses to 0 on iOS
          <View key={i} style={{ width: tile, height: tile * 4 / 3, borderRadius: 14, backgroundImage: `linear-gradient(160deg, ${TILE_COLORS[(i * 5 + Math.floor(i / 4)) % 8]})` }} />
        ))}
      </View>
      <View pointerEvents="none" style={{ position: 'absolute', inset: 0, backgroundImage: 'linear-gradient(180deg, rgba(11,12,14,0.35) 0%, rgba(11,12,14,0.55) 45%, rgba(11,12,14,0.92) 100%)' }} />

      {/* iOS lifts the form with automaticallyAdjustKeyboardInsets; Android (edge to edge) needs the padding. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'android' ? 'padding' : undefined}>
      <ScrollView keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + 48, paddingBottom: insets.bottom + 16, paddingHorizontal: 20, gap: 28 }}>
        <View style={{ alignItems: 'center', gap: 14 }}>
          <GlassView style={{ ...glassTint, width: 76, height: 76, borderRadius: 20, alignItems: 'center', justifyContent: 'center' }}>
            <Image source={mark} style={{ width: 26, height: 32.5 }} />
          </GlassView>
          <RNText accessibilityRole="header" style={{ color: '#f5f5f7', fontSize: 34, fontWeight: '700' }}>Declutter</RNText>
          <RNText style={{ color: 'rgba(235,235,245,0.72)', fontSize: 17, lineHeight: 23, textAlign: 'center', maxWidth: 280 }}>
            Swipe through the clutter in your Immich library. Keep what matters.
          </RNText>
        </View>

        <View style={{ marginTop: 'auto', gap: 14 }}>
          <GlassView style={{ ...glassTint, borderRadius: 26, overflow: 'hidden' }}>
            <View style={row}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <RNText style={label}>Declutter server</RNText>
                <ServerChip status={form.status} />
              </View>
              <RNTextInput style={field} defaultValue={form.server ?? ''} placeholder="https://name.ts.net:8443" placeholderTextColor="rgba(235,235,245,0.45)"
                onChangeText={form.setAddress} onBlur={form.checkAddress} keyboardType="url" textContentType="URL" autoCapitalize="none" autoCorrect={false}
                accessibilityLabel="Declutter server address" />
              {form.status === 'not-declutter' || form.status === 'unreachable'
                ? <RNText style={{ color: '#ffb4a8', fontSize: 13 }}>{SERVER_PROBLEM[form.status]}</RNText> : null}
            </View>
            <View style={hairline} />
            <View style={row}>
              <RNText style={label}>Immich email</RNText>
              <RNTextInput style={field} placeholder="you@example.com" placeholderTextColor="rgba(235,235,245,0.45)" onChangeText={form.setEmail}
                keyboardType="email-address" textContentType="username" autoComplete="email" autoCapitalize="none" autoCorrect={false} accessibilityLabel="Email" />
            </View>
            <View style={hairline} />
            <View style={row}>
              <RNText style={label}>Password</RNText>
              <RNTextInput style={field} placeholder="Required" placeholderTextColor="rgba(235,235,245,0.45)" onChangeText={form.setPassword}
                secureTextEntry textContentType="password" autoComplete="current-password" returnKeyType="go" onSubmitEditing={form.submit} accessibilityLabel="Password" />
            </View>
          </GlassView>
          {form.error ? <RNText accessibilityLiveRegion="polite" style={{ color: '#ffb4a8', fontSize: 15, textAlign: 'center' }}>{form.error}</RNText> : null}
          <Pressable onPress={form.busy ? undefined : form.submit} accessibilityRole="button" accessibilityState={{ busy: form.busy }}
            style={({ pressed }) => ({ height: 54, borderRadius: 27, backgroundColor: '#6cc08b', alignItems: 'center', justifyContent: 'center', opacity: pressed || form.busy ? 0.7 : 1 })}>
            <RNText style={{ color: '#06210f', fontSize: 17, fontWeight: '600' }}>{form.busy ? 'Signing in…' : 'Sign in'}</RNText>
          </Pressable>
          <RNText style={{ color: 'rgba(235,235,245,0.6)', fontSize: 13, lineHeight: 18, textAlign: 'center', marginHorizontal: 8 }}>
            Your phone needs to reach your server, for example with Tailscale or a VPN. The address is saved, so you only type it once.
          </RNText>
          <Pressable onPress={form.tryDemo} accessibilityRole="button" hitSlop={8} style={{ alignSelf: 'center', paddingVertical: 6 }}>
            <RNText style={{ color: '#7fd39d', fontSize: 15, fontWeight: '600' }}>No server? Try with sample photos</RNText>
          </Pressable>
        </View>
      </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

function ServerChip({ status }: { status: Check['result'] | null }) {
  if (status !== 'ok' && status !== 'checking') return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      {status === 'ok' ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: '#7fd39d' }} /> : null}
      <RNText style={{ color: status === 'ok' ? '#7fd39d' : 'rgba(235,235,245,0.6)', fontSize: 12, fontWeight: '600' }}>{status === 'ok' ? 'Connected' : 'Checking…'}</RNText>
    </View>
  );
}
