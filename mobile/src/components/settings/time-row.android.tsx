import { Host, TimePickerDialog } from '@expo/ui/jetpack-compose';
import { useState } from 'react';
import { Pressable, Text } from 'react-native';
import { fmtTime } from '../../../../shared/reminder.ts';

const toHHMM = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Android: the row shows the time; tapping it opens Material's time picker dialog, which saves on OK. */
export function TimeRow({ label, value, onChange }: { label: string; value: string; onChange: (hhmm: string) => void }) {
  const [open, setOpen] = useState(false);
  const [h, m] = value.split(':').map(Number);
  const initial = new Date(); initial.setHours(h, m, 0, 0);
  return (
    <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`${label}: ${fmtTime(value)}`}
      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 14 }}>
      <Text style={{ color: '#f5f5f7', fontSize: 16, flex: 1 }}>{label}</Text>
      <Text style={{ color: '#8fd6a8', fontSize: 16 }}>{fmtTime(value)}</Text>
      {open && (
        <Host matchContents>
          <TimePickerDialog initialDate={initial.toISOString()} onDismissRequest={() => setOpen(false)}
            onDateSelected={(d) => { setOpen(false); onChange(toHHMM(d)); }} />
        </Host>
      )}
    </Pressable>
  );
}
