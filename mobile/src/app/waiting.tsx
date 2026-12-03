import { Button, FieldGroup, Host } from '@expo/ui';
import { Text as RNText, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSession } from '@/lib/session';

/** Signed in, but not in yet: waiting for the admin, or the server can't be reached right now. */
export default function Waiting() {
  const { me, offline, refreshMe, signOut } = useSession();
  const insets = useSafeAreaInsets();
  const title = offline ? 'Can’t reach Declutter' : `Hi ${me?.name ?? ''}`;
  const body = offline
    ? 'Check that Tailscale (or your VPN) is on and your server is awake, then try again.'
    : 'Your account is ready. Ask the admin to turn on Declutter for you, then check again.';
  return (
    <View style={{ flex: 1, paddingTop: insets.top + 24 }}>
      <View style={{ paddingHorizontal: 20, gap: 6, marginBottom: 8 }}>
        <RNText style={{ color: 'white', fontSize: 34, fontWeight: '700' }}>{title}</RNText>
        <RNText style={{ color: '#9aa0a6', fontSize: 17 }}>{body}</RNText>
      </View>
      <Host style={{ flex: 1 }}>
        <FieldGroup>
          <FieldGroup.Section>
            <Button label={offline ? 'Try again' : 'Check again'} variant="filled" onPress={() => { refreshMe(); }} />
            <Button label="Sign out" variant="text" onPress={() => { signOut(); }} />
          </FieldGroup.Section>
        </FieldGroup>
      </Host>
    </View>
  );
}
