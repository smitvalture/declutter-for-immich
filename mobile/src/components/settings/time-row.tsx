import { DatePicker, Host } from '@expo/ui/swift-ui';
import { useRef } from 'react';
import { Text, View } from 'react-native';

const toDate = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); const d = new Date(); d.setHours(h, m, 0, 0); return d; };
const toHHMM = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** iPhone: SwiftUI's compact time picker. The wheel reports every stop, so a time is saved after a short pause. */
export function TimeRow({ label, value, onChange }: { label: string; value: string; onChange: (hhmm: string) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 8 }}>
      <Text style={{ color: '#f5f5f7', fontSize: 16, flex: 1 }}>{label}</Text>
      <Host matchContents>
        <DatePicker selection={toDate(value)} displayedComponents={['hourAndMinute']}
          onDateChange={(d) => { clearTimeout(timer.current); timer.current = setTimeout(() => onChange(toHHMM(d)), 1200); }} />
      </Host>
    </View>
  );
}
