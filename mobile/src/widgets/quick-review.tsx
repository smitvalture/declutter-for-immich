// iPhone widget: review suggestions one photo at a time with Keep / Delete. Taps are only recorded here; the app
// sends them to the server later (src/lib/quick-sync.ts). The Android one is quick-review.android.tsx.
// Everything inside the 'widget' function runs in the widget's own runtime: no imports or outer constants there.
// Button targets carry the photo id: a press is matched against the stored props, so a second tap before the widget
// redraws (or after a refill) would otherwise decide the next photo, unseen. With the id it matches nothing.
import { Button, HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { aspectRatio, buttonStyle, clipShape, containerBackground, font, foregroundStyle, frame, resizable, tint } from '@expo/ui/swift-ui/modifiers';
import { createWidget } from 'expo-widgets';
import type { QuickProps } from '../lib/quick-core';

const QuickReview = (props: QuickProps) => {
  'widget';
  const bg = containerBackground('#121314', 'widget');
  const item = props.items[props.index];
  if (!item) {
    return (
      <VStack spacing={4} modifiers={[bg, frame({ maxWidth: Infinity, maxHeight: Infinity })]}>
        <Text modifiers={[font({ size: 17, weight: 'semibold' }), foregroundStyle('#f5f5f7')]}>
          {props.decisions.length ? 'All done here' : 'Nothing to review'}
        </Text>
        {props.decisions.length ? (
          <Text modifiers={[font({ size: 13 }), foregroundStyle('#a1a1a6')]}>{`Open Declutter to send ${props.decisions.length}`}</Text>
        ) : null}
      </VStack>
    );
  }
  const next = (action: 'keep' | 'delete') => ({ index: props.index + 1, decisions: [...props.decisions, { id: item.id, action }] });
  return (
    <HStack spacing={12} modifiers={[bg]}>
      <Image uiImage={item.image} modifiers={[resizable(), aspectRatio({ contentMode: 'fill' }), frame({ maxWidth: Infinity, maxHeight: Infinity }), clipShape('roundedRectangle', 14)]} />
      <VStack alignment="leading" spacing={2} modifiers={[frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: 'leading' })]}>
        <Text modifiers={[font({ size: 15, weight: 'semibold' }), foregroundStyle('#f5f5f7')]}>{item.label}</Text>
        {item.date ? <Text modifiers={[font({ size: 13 }), foregroundStyle('#a1a1a6')]}>{item.date}</Text> : null}
        <Text modifiers={[font({ size: 12 }), foregroundStyle('#a1a1a6')]}>{`${props.index + 1} of ${props.items.length}`}</Text>
        <Spacer />
        <HStack spacing={6}>
          <Button label="Keep" target={`keep:${item.id}`} onPress={() => next('keep')} modifiers={[buttonStyle('bordered'), tint('#7fd39d')]} />
          <Button label="Delete" target={`delete:${item.id}`} onPress={() => next('delete')} modifiers={[buttonStyle('bordered'), tint('#ff8a7a')]} />
        </HStack>
      </VStack>
    </HStack>
  );
};

export default createWidget<QuickProps>('QuickReview', QuickReview, { items: [], index: 0, decisions: [] });
