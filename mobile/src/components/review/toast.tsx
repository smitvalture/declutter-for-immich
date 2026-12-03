import { Pressable, Text } from 'react-native';
import { Glass } from '../glass';

/** One line at the top: an error (stays until dismissed or replaced) or a short note. Tap to dismiss. */
export function Toast({ message, error, top, onDismiss }: { message: string; error: boolean; top: number; onDismiss: () => void }) {
  if (!message) return null;
  return (
    <Pressable onPress={onDismiss} accessibilityRole="alert" accessibilityHint="Tap to dismiss" style={{ position: 'absolute', top, left: 16, right: 16, alignItems: 'center' }}>
      <Glass style={{ borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10 }}>
        <Text style={{ color: error ? '#ffb4a8' : '#f5f5f7', fontSize: 15, textAlign: 'center' }}>{message}</Text>
      </Glass>
    </Pressable>
  );
}
