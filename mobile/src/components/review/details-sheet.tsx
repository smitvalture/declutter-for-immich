import { BottomSheet, Column, Row, Text } from '@expo/ui';
import type { Card } from '../../../../server/routes.ts';
import { TITLE, why } from '../../../../shared/describe.ts';
import { fmtBytes, idsOf } from '../../../../shared/queue.ts';

const fmtDate = (iso: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '');

/** Why this was suggested, and the facts: taken, size, what deleting frees, camera, place (only the ones known). */
export function DetailsSheet({ card, frees, open, onClose }: { card: Card; frees: string; open: boolean; onClose: () => void }) {
  const facts = [
    ['Taken', fmtDate(card.date)], ['Size', card.sizeBytes ? fmtBytes(card.sizeBytes) : ''], ['Deleting frees', frees],
    ['Camera', card.camera ?? ''], ['Place', card.place ?? ''],
  ].filter(([, v]) => v);
  return (
    <BottomSheet isPresented={open} onDismiss={onClose} contentPadding={{ top: 24, bottom: 32, left: 20, right: 20 }}>
      <Column spacing={14} alignment="start">
        <Text textStyle={{ fontSize: 22, fontWeight: '700' }}>{TITLE[card.reason] ?? card.detail}</Text>
        <Text textStyle={{ fontSize: 16 }}>{why(card.reason, idsOf(card).length + (card.keep?.length ?? 0), card)}</Text>
        {facts.map(([k, v]) => (
          <Row key={k} spacing={12}>
            <Text textStyle={{ fontSize: 15, color: '#8e8e93' }} style={{ width: 120 }}>{k}</Text>
            <Text textStyle={{ fontSize: 15 }}>{v}</Text>
          </Row>
        ))}
      </Column>
    </BottomSheet>
  );
}
