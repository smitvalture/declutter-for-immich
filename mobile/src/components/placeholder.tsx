import { ScrollView, Text } from 'react-native';

/** Stand-in for a screen not built yet (Phase 2 and 3). */
export function Placeholder({ title }: { title: string }) {
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 24, gap: 8 }}>
      <Text style={{ color: 'white', fontSize: 34, fontWeight: '700' }}>{title}</Text>
      <Text style={{ color: '#9aa0a6', fontSize: 17 }}>Coming in the next phase.</Text>
    </ScrollView>
  );
}
