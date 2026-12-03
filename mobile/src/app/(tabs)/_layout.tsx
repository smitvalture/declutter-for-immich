import * as QuickActions from 'expo-quick-actions';
import { useQuickActionRouting, type RouterAction } from 'expo-quick-actions/router';
import { NativeTabs } from 'expo-router/native-tabs';
import { useEffect } from 'react';

// Long-press the app icon: straight to a category or a tab. Set from here (signed in only); sign-out clears them.
// Android has no static shortcuts, so both platforms set them at runtime. The icons are SF Symbols (iOS only).
const SHORTCUTS: RouterAction[] = [
  { id: 'bursts', title: 'Review bursts', icon: 'symbol:square.stack.3d.down.right', params: { href: '/?category=burst' } },
  { id: 'big-videos', title: 'Big videos', icon: 'symbol:video', params: { href: '/?category=big_video' } },
  { id: 'deleted', title: 'Recently deleted', icon: 'symbol:trash', params: { href: '/deleted' } },
];

/** The four tabs: the system tab bar on iOS (Liquid Glass on iOS 26+), Material 3 bottom navigation on Android. */
export default function TabsLayout() {
  useQuickActionRouting();
  useEffect(() => { QuickActions.setItems(SHORTCUTS).catch(() => {}); }, []);
  return (
    <NativeTabs>
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Icon sf={{ default: 'photo.on.rectangle', selected: 'photo.fill.on.rectangle.fill' }} md="photo_library" />
        <NativeTabs.Trigger.Label>Review</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="progress">
        <NativeTabs.Trigger.Icon sf="chart.bar" md="bar_chart" />
        <NativeTabs.Trigger.Label>Progress</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="deleted">
        <NativeTabs.Trigger.Icon sf="trash" md="delete" />
        <NativeTabs.Trigger.Label>Deleted</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Icon sf="gearshape" md="settings" />
        <NativeTabs.Trigger.Label>Settings</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
