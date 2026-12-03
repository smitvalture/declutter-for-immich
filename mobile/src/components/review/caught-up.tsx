import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { Icon } from '../icon';

/** Nothing left to review. */
export function CaughtUp({ children }: { children?: ReactNode }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 32 }}>
      <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: '#1f3a2a', alignItems: 'center', justifyContent: 'center' }}>
        <Icon ios="checkmark" android="check" size={36} color="#7fd39d" />
      </View>
      <Text accessibilityRole="header" style={{ color: '#f5f5f7', fontSize: 22, fontWeight: '600' }}>All caught up</Text>
      <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 16 }}>New suggestions arrive every day.</Text>
      {children}
    </View>
  );
}
