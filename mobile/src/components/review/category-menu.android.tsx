import { DropdownMenu, Host, RNHostView, SelectableDropdownMenuItem, Text } from '@expo/ui/jetpack-compose';
import { useState } from 'react';
import { Pressable, Text as RNText } from 'react-native';
import { TITLE } from '../../../../shared/describe.ts';
import { categoryLabel } from '../../lib/review-core';
import type { Category } from '../../lib/use-review';
import { Icon } from '../icon';

/** Android: a Material 3 dropdown menu opened from the header's capsule (the form-style Picker is too big here). */
export function CategoryMenu({ categories, category, onChoose }: { categories: Category[]; category: string; onChoose: (c: string) => void }) {
  const [open, setOpen] = useState(false);
  const items = [{ value: '', label: 'All' }, ...categories.map((c) => ({ value: c.reason, label: categoryLabel(c) }))];
  return (
    <Host matchContents>
    <DropdownMenu expanded={open} onDismissRequest={() => setOpen(false)}>
      <DropdownMenu.Trigger>
        <RNHostView matchContents>
        <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Category"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 44 }}>
          <RNText style={{ color: '#f5f5f7', fontSize: 16 }} numberOfLines={1}>{category ? TITLE[category] ?? category : 'All'}</RNText>
          <Icon ios="chevron.down" android="arrow_drop_down" size={20} />
        </Pressable>
        </RNHostView>
      </DropdownMenu.Trigger>
      <DropdownMenu.Items>
        {items.map((i) => (
          <SelectableDropdownMenuItem key={i.value} selected={i.value === category} onClick={() => { setOpen(false); onChoose(i.value); }}>
            <SelectableDropdownMenuItem.Text><Text>{i.label}</Text></SelectableDropdownMenuItem.Text>
          </SelectableDropdownMenuItem>
        ))}
      </DropdownMenu.Items>
    </DropdownMenu>
    </Host>
  );
}
