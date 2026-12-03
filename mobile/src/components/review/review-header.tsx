import { Pressable, Text, View } from 'react-native';
import type { Category } from '../../lib/use-review';
import { Glass } from '../glass';
import { Icon } from '../icon';
import { CategoryMenu } from './category-menu';

/** The floating header: the category menu (with counts), how many are left, and the grid toggle where it applies. */
export function ReviewHeader({ top, categories, category, onChoose, left, grid }: {
  top: number; categories: Category[]; category: string; onChoose: (c: string) => void; left?: number;
  grid?: { on: boolean; toggle: () => void };
}) {
  return (
    <View style={{ position: 'absolute', top, left: 12, right: 12, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Glass style={{ borderRadius: 22, paddingHorizontal: 6, height: 44, justifyContent: 'center', flexShrink: 1 }}>
        <CategoryMenu categories={categories} category={category} onChoose={onChoose} />
      </Glass>
      <View style={{ flex: 1 }} />
      {left !== undefined && (
        <Glass style={{ borderRadius: 22, paddingHorizontal: 14, height: 44, justifyContent: 'center' }}>
          <Text style={{ color: '#f5f5f7', fontSize: 15 }}><Text style={{ fontWeight: '700' }}>{left.toLocaleString('en-IN')}</Text> left</Text>
        </Glass>
      )}
      {grid && (
        <Pressable onPress={grid.toggle} accessibilityRole="button" accessibilityState={{ selected: grid.on }}
          accessibilityLabel={grid.on ? 'Show one at a time' : 'Show as grid'}>
          <Glass style={{ borderRadius: 22, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Icon ios={grid.on ? 'rectangle' : 'square.grid.3x3'} android={grid.on ? 'crop_portrait' : 'grid_view'} size={20} />
          </Glass>
        </Pressable>
      )}
    </View>
  );
}
