import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { fmtBytes } from '../../../../shared/queue.ts';

const day = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const HEIGHT = 140;

/** Space freed each week, 12 bars: the tallest is labelled; tap a bar to see its value. */
export function WeekChart({ weeks }: { weeks: { week: string; bytes: number }[] }) {
  const max = Math.max(1, ...weeks.map((w) => w.bytes));
  const tallest = weeks.reduce((b, w, i) => (w.bytes > weeks[b].bytes ? i : b), 0);
  const [picked, setPicked] = useState<number | null>(null);
  const shown = picked ?? (weeks[tallest]?.bytes ? tallest : null);
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 13 }}>Space freed each week</Text>
      <Text style={{ color: '#f5f5f7', fontSize: 15, minHeight: 20 }}>
        {shown === null ? '' : `${weeks[shown].bytes ? fmtBytes(weeks[shown].bytes) : 'Nothing'} · ${shown === weeks.length - 1 ? 'this week' : `week of ${day(weeks[shown].week)}`}`}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: HEIGHT, gap: 4 }}>
        {weeks.map((w, i) => (
          <Pressable key={w.week} onPress={() => setPicked(i)} style={{ flex: 1, height: HEIGHT, justifyContent: 'flex-end' }}
            accessibilityRole="button" accessibilityLabel={`Week of ${day(w.week)}: ${w.bytes ? fmtBytes(w.bytes) : 'nothing'}`}>
            <View style={{ height: w.bytes ? Math.max(4, (w.bytes / max) * HEIGHT) : 0, borderRadius: 4,
              backgroundColor: i === shown ? '#7fd39d' : 'rgba(127,211,157,0.45)' }} />
          </Pressable>
        ))}
      </View>
      <View style={{ height: 14 }}>
        {weeks.map((w, i) => (i % 4 === 0 && i < weeks.length - 2 ? (
          <Text key={w.week} style={{ position: 'absolute', left: `${(i / weeks.length) * 100}%`, color: 'rgba(235,235,245,0.5)', fontSize: 11 }}>{day(w.week)}</Text>
        ) : null))}
        <Text style={{ position: 'absolute', right: 0, color: 'rgba(235,235,245,0.5)', fontSize: 11 }}>This week</Text>
      </View>
      {weeks.every((w) => !w.bytes) && <Text style={{ color: 'rgba(235,235,245,0.6)', fontSize: 14 }}>Nothing deleted in the last 12 weeks yet.</Text>}
    </View>
  );
}
