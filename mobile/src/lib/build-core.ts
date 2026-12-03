// What Settings › About says about this build: plain TypeScript (no React Native), tested by the root runner.

const FREE_PROVISIONING_DAYS = 7; // a free Apple account signs an app for 7 days

/**
 * When an iPhone build stops opening: its build number is the build time (`YYYYMMDDHHmm`, set by
 * scripts/reinstall-ios.sh) plus 7 days. Null for Android, development builds (`1`) and anything unparsable.
 */
export function buildExpiry(build: string | null, platform: 'ios' | 'android'): Date | null {
  const m = platform === 'ios' && build ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(build) : null;
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const built = new Date(y, mo - 1, d, h, mi);
  if (built.getFullYear() !== y || built.getMonth() !== mo - 1 || built.getDate() !== d || built.getHours() !== h || built.getMinutes() !== mi) return null;
  built.setDate(built.getDate() + FREE_PROVISIONING_DAYS);
  return built;
}

export function aboutLines(o: { version: string | null; build: string | null; updateId: string | null; channel: string | null; isEmbedded: boolean; expiry: Date | null }): string[] {
  const day = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return [
    `Version ${o.version ?? '?'} (build ${o.build ?? '?'})`,
    o.isEmbedded || !o.updateId ? 'Update: built in' : `Update: ${o.updateId.slice(0, 8)}`,
    ...(o.channel ? [`Channel: ${o.channel}`] : []),
    ...(o.expiry ? [`This build stops opening on ${day(o.expiry)}.`] : []),
  ];
}
