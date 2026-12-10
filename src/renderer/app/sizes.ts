/** Panel split sizes, remembered per layout in settings. */
import { useState } from 'react';
import { setSettings, useSettings } from '../state/settings';

export function useSizes(key: string, def: number[]): [number[], (s: number[]) => void] {
  const stored = useSettings((s) => s.layoutSizes[key]);
  const [local, setLocal] = useState<number[] | null>(null);
  const sizes = local ?? (stored && stored.length === def.length ? stored : def);
  return [
    sizes,
    (s) => {
      setLocal(s);
      setSettings({ layoutSizes: { ...useSettings.getState().layoutSizes, [key]: s } });
    },
  ];
}
