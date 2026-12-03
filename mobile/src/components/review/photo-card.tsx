import { Image } from 'expo-image';
import { StyleSheet } from 'react-native';

/** The photo, edge to edge (inside a SwipeCard). */
export function PhotoCard({ uri, headers, onMissing }: { uri: string; headers: Record<string, string>; onMissing: () => void }) {
  return (
    <Image source={{ uri, headers }} style={StyleSheet.absoluteFill} contentFit="contain" transition={120}
      onError={onMissing} accessibilityIgnoresInvertColors />
  );
}
