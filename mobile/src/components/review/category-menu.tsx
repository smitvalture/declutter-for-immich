import { Host, Picker } from '@expo/ui';
import { categoryLabel } from '../../lib/review-core';
import type { Category } from '../../lib/use-review';

/** iPhone: SwiftUI's menu picker (a pull-down listing All and each category with its count). */
export function CategoryMenu({ categories, category, onChoose }: { categories: Category[]; category: string; onChoose: (c: string) => void }) {
  return (
    <Host matchContents>
      <Picker selectedValue={category} onValueChange={onChoose} accessibilityLabel="Category">
        <Picker.Item label="All" value="" />
        {categories.map((c) => <Picker.Item key={c.reason} label={categoryLabel(c)} value={c.reason} />)}
      </Picker>
    </Host>
  );
}
