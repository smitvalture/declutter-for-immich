import { Stack } from 'expo-router';
import { Platform } from 'react-native';

/** iPhone: a large-title header that turns to glass when the page scrolls under it. Android: a plain top bar
 * (its Stack has no large titles, and a see-through bar would sit over the content). */
export default function DeletedLayout() {
  return (
    <Stack screenOptions={{ headerTransparent: Platform.OS === 'ios', headerLargeTitleEnabled: true,
      ...(Platform.OS === 'android' && { headerStyle: { backgroundColor: '#000' }, headerTitleStyle: { color: '#f5f5f7' } }), headerShadowVisible: false, headerLargeTitleShadowVisible: false, headerTintColor: '#f5f5f7' }}>
      <Stack.Screen name="index" options={{ title: 'Recently deleted' }} />
    </Stack>
  );
}
