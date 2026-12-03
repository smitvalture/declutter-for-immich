// Android only: a widget's saved props as JSON, including taps on its buttons. null on iOS or before the first update.
import { requireOptionalNativeModule } from 'expo';

const native = requireOptionalNativeModule<{ read(name: string): string | null }>('WidgetProps');

export const readWidgetProps = (name: string): string | null => native?.read(name) ?? null;
