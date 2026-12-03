import { SymbolView, type SymbolViewProps } from 'expo-symbols';

/** An SF Symbol on iPhone, the matching Material Symbol on Android. */
export function Icon({ ios, android, size = 22, color = '#f5f5f7' }: {
  ios: SymbolViewProps['name'] & string; android: string; size?: number; color?: string;
}) {
  return <SymbolView name={{ ios, android } as SymbolViewProps['name']} size={size} tintColor={color} />;
}
