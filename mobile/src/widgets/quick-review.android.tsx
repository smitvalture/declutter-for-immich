// Android widget: review suggestions one photo at a time with Keep / Delete (the iPhone one is quick-review.tsx).
// Taps are only recorded here; the app sends them to the server later (src/lib/quick-sync.ts).
// Everything inside the 'widget' function runs in the widget's own runtime: no imports or outer constants there.
// The widget renderer ignores weight(), so the layout uses fixed widths and Box alignment instead.
// Button targets carry the photo id (see quick-review.tsx); Compose's Button type has no `target`, but it's passed through.
import { Box, Button, Column, Image, Row, Spacer, Text } from '@expo/ui/jetpack-compose';
import { background, cornerRadius, fillMaxHeight, fillMaxSize, paddingAll, width } from '@expo/ui/jetpack-compose/modifiers';
import { createWidget } from 'expo-widgets';
import type { QuickProps } from '../lib/quick-core';

const QuickReview = (props: QuickProps) => {
  'widget';
  const item = props.items[props.index];
  if (!item) {
    return (
      <Column modifiers={[fillMaxSize(), cornerRadius(24), background('#121314'), paddingAll(16)]}>
        <Text color="#f5f5f7" style={{ fontSize: 17, fontWeight: '600' }}>{props.decisions.length ? 'All done here' : 'Nothing to review'}</Text>
        {props.decisions.length ? <Text color="#a1a1a6" style={{ fontSize: 13 }}>{`Open Declutter to send ${props.decisions.length}`}</Text> : null}
      </Column>
    );
  }
  const next = (action: 'keep' | 'delete') => ({ index: props.index + 1, decisions: [...props.decisions, { id: item.id, action }] });
  return (
    <Row modifiers={[fillMaxSize(), cornerRadius(24), background('#121314'), paddingAll(12)]}>
      <Image source={{ uri: item.image }} contentScale="crop" modifiers={[width(140), fillMaxHeight(), cornerRadius(16)]} />
      <Spacer modifiers={[width(12)]} />
      <Box modifiers={[fillMaxSize()]} contentAlignment="bottomStart">
        <Column modifiers={[fillMaxSize()]}>
          <Text color="#f5f5f7" style={{ fontSize: 15, fontWeight: '600' }}>{item.label}</Text>
          {item.date ? <Text color="#a1a1a6" style={{ fontSize: 13 }}>{item.date}</Text> : null}
          <Text color="#a1a1a6" style={{ fontSize: 12 }}>{`${props.index + 1} of ${props.items.length}`}</Text>
        </Column>
        <Row>
          <Button {...({ target: `keep:${item.id}` } as object)} onClick={() => next('keep')} colors={{ containerColor: '#7fd39d', contentColor: '#121314' }}><Text>Keep</Text></Button>
          <Spacer modifiers={[width(8)]} />
          <Button {...({ target: `delete:${item.id}` } as object)} onClick={() => next('delete')} colors={{ containerColor: '#ff8a7a', contentColor: '#121314' }}><Text>Delete</Text></Button>
        </Row>
      </Box>
    </Row>
  );
};

export default createWidget<QuickProps>('QuickReview', QuickReview, { items: [], index: 0, decisions: [] });
