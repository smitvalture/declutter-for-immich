import { GlassView, isLiquidGlassAvailable, type GlassViewProps } from 'expo-glass-effect';

/** Android and iOS before 26 have no Liquid Glass (GlassView is a plain view): a frosted tint keeps panels readable. */
export const glassTint = isLiquidGlassAvailable() ? {} : { backgroundColor: 'rgba(40,42,46,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)' };

/** Liquid Glass where the phone has it, the frosted tint elsewhere. */
export function Glass({ style, ...rest }: GlassViewProps) {
  return <GlassView {...rest} style={[glassTint, style]} />;
}
