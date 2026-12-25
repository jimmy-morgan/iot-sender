import type { Tone } from './format';

export const TONE_TEXT: Record<Tone, string> = {
  green: 'text-cold-deep',
  red: 'text-excursion',
  amber: 'text-warn',
  gray: 'text-steel',
  blue: 'text-glacier',
};

export const TONE_SOFT: Record<Tone, string> = {
  green: 'bg-ice text-cold-deep',
  red: 'bg-excursion-soft text-excursion',
  amber: 'bg-warn-soft text-warn',
  gray: 'bg-steel-soft text-steel',
  blue: 'bg-glacier-soft text-glacier',
};

export const TONE_SOLID: Record<Tone, string> = {
  green: 'bg-cold',
  red: 'bg-excursion',
  amber: 'bg-warn',
  gray: 'bg-steel',
  blue: 'bg-glacier',
};

export interface JsonTab {
  label: string;
  /** Already formatted JSON text. */
  text: string;
}

export function paxafeTabs(payloads: { paxafe_sensor: unknown; paxafe_location: unknown }): JsonTab[] {
  return [
    { label: 'PAXAFE sensor', text: JSON.stringify(payloads.paxafe_sensor, null, 2) },
    { label: 'PAXAFE location', text: JSON.stringify(payloads.paxafe_location, null, 2) },
  ];
}

export const TABLE = 'mt-4 w-full border-collapse text-left text-[13px]';
export const TH = 'border-b border-mist bg-frost px-2 py-1.5 font-medium whitespace-nowrap text-muted';
export const TD = 'border-b border-mist/70 px-2 py-1.5 align-top break-words';
