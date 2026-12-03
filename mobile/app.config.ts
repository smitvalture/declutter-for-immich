import type { ConfigContext, ExpoConfig } from 'expo/config';

// app.json holds the app's config; this adds what changes per build (nothing about the home network, ever):
// - DECLUTTER_BUILD (YYYYMMDDHHmm, set by scripts/reinstall-ios.sh): the iPhone build number, so Settings › About can say
//   when a free-provisioned build stops opening. Version numbers are left out of the update fingerprint by default.
// - The update channel of a local build is production (EAS builds take theirs from eas.json). Fixed on purpose: the
//   channel header is part of the update fingerprint, so a variable here would give builds a runtime no update matches.
export default ({ config }: ConfigContext): ExpoConfig => {
  const build = process.env.DECLUTTER_BUILD;
  return {
    ...config,
    name: config.name ?? 'Declutter',
    slug: config.slug ?? 'declutter',
    ios: { ...config.ios, ...(build && { buildNumber: build }) },
    updates: { ...config.updates, requestHeaders: { 'expo-channel-name': 'production' } },
  };
};
