// Android widget: photos waiting for review and space freed so far (the iPhone one is waiting.tsx).
// Everything inside the 'widget' function runs in the widget's own runtime: no imports or outer constants there.
import { Column, Spacer, Text } from '@expo/ui/jetpack-compose';
import { background, cornerRadius, fillMaxSize, paddingAll } from '@expo/ui/jetpack-compose/modifiers';
import { createWidget } from 'expo-widgets';

export type WaitingProps = { cards: number; freed: string };

const Waiting = (props: WaitingProps) => {
  'widget';
  return (
    <Column modifiers={[fillMaxSize(), cornerRadius(24), background('#121314'), paddingAll(16)]}>
      <Text color="#7fd39d" style={{ fontSize: 13, fontWeight: '600' }}>Declutter</Text>
      <Spacer />
      <Text color="#f5f5f7" style={{ fontSize: 40, fontWeight: '700' }}>{String(props.cards)}</Text>
      <Text color="#a1a1a6" style={{ fontSize: 13 }}>{props.cards === 1 ? 'photo to review' : 'photos to review'}</Text>
      {props.freed ? <Text color="#7fd39d" style={{ fontSize: 13, fontWeight: '500' }}>{`${props.freed} freed`}</Text> : null}
    </Column>
  );
};

export default createWidget<WaitingProps>('Waiting', Waiting, { cards: 0, freed: '' });
