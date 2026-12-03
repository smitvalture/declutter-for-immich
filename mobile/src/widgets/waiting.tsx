// iPhone widget: photos waiting for review and space freed so far. Home screen (small) and Lock Screen.
// Everything inside the 'widget' function runs in the widget's own runtime: no imports or outer constants there.
import { AccessoryWidgetBackground, Spacer, Text, VStack, ZStack } from '@expo/ui/swift-ui';
import { containerBackground, font, foregroundStyle, frame } from '@expo/ui/swift-ui/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';

export type WaitingProps = { cards: number; freed: string };

const Waiting = (props: WaitingProps, env: WidgetEnvironment) => {
  'widget';
  const bg = containerBackground('#121314', 'widget');
  const label = props.cards === 1 ? 'photo to review' : 'photos to review';
  if (env.widgetFamily === 'accessoryCircular') {
    return (
      <ZStack modifiers={[bg]}>
        <AccessoryWidgetBackground />
        <Text modifiers={[font({ size: 20, weight: 'bold', design: 'rounded' })]}>{props.cards}</Text>
      </ZStack>
    );
  }
  if (env.widgetFamily === 'accessoryRectangular') {
    return (
      <VStack alignment="leading" spacing={0} modifiers={[bg, frame({ maxWidth: Infinity, alignment: 'leading' })]}>
        <Text modifiers={[font({ size: 15, weight: 'semibold' })]}>Declutter</Text>
        <Text>{`${props.cards} ${label}`}</Text>
        {props.freed ? <Text>{`${props.freed} freed`}</Text> : null}
      </VStack>
    );
  }
  if (env.widgetFamily === 'accessoryInline') return <Text modifiers={[bg]}>{`${props.cards} to declutter`}</Text>;
  return (
    <VStack alignment="leading" spacing={2} modifiers={[bg, frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: 'leading' })]}>
      <Text modifiers={[font({ size: 13, weight: 'semibold' }), foregroundStyle('#7fd39d')]}>Declutter</Text>
      <Spacer />
      <Text modifiers={[font({ size: 44, weight: 'bold', design: 'rounded' }), foregroundStyle('#f5f5f7')]}>{props.cards}</Text>
      <Text modifiers={[font({ size: 13 }), foregroundStyle('#a1a1a6')]}>{label}</Text>
      {props.freed ? <Text modifiers={[font({ size: 13, weight: 'medium' }), foregroundStyle('#7fd39d')]}>{`${props.freed} freed`}</Text> : null}
    </VStack>
  );
};

export default createWidget<WaitingProps>('Waiting', Waiting, { cards: 0, freed: '' });
