import { Pressable, Text, View } from 'react-native';
import { Icon } from '../icon';

const pill = { height: 52, borderRadius: 26, flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 } as const;

/** Delete · Undo · Keep. */
export function Controls({ onDelete, onUndo, onKeep, canDelete, canUndo, busy }: {
  onDelete: () => void; onUndo: () => void; onKeep: () => void; canDelete: boolean; canUndo: boolean; busy: boolean;
}) {
  const del = canDelete && !busy, undo = canUndo && !busy, keep = !busy;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Pressable onPress={onDelete} disabled={!del} accessibilityRole="button" accessibilityLabel="Delete"
        style={({ pressed }) => [pill, { backgroundColor: '#5c1f1a', opacity: !del ? 0.4 : pressed ? 0.7 : 1 }]}>
        <Icon ios="trash" android="delete" color="#ffb4a8" />
        <Text style={{ color: '#ffdad5', fontSize: 17, fontWeight: '600' }}>Delete</Text>
      </Pressable>
      <Pressable onPress={onUndo} disabled={!undo} accessibilityRole="button" accessibilityLabel="Undo last decision"
        style={({ pressed }) => ({ width: 52, height: 52, borderRadius: 26, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center', opacity: !undo ? 0.4 : pressed ? 0.7 : 1 })}>
        <Icon ios="arrow.uturn.backward" android="undo" />
      </Pressable>
      <Pressable onPress={onKeep} disabled={!keep} accessibilityRole="button" accessibilityLabel="Keep"
        style={({ pressed }) => [pill, { backgroundColor: '#6cc08b', opacity: !keep ? 0.4 : pressed ? 0.7 : 1 }]}>
        <Icon ios="checkmark" android="check" color="#06210f" />
        <Text style={{ color: '#06210f', fontSize: 17, fontWeight: '600' }}>Keep</Text>
      </Pressable>
    </View>
  );
}
