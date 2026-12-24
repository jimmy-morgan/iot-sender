export const FIELDS = [
  'deviceId',
  'deviceName',
  'temperatureC',
  'humidityPct',
  'batteryPct',
  'timestampMs',
  'latitude',
  'longitude',
] as const;

export type Field = (typeof FIELDS)[number];
export type FormInput = Record<Field, string>;

/** A number when the text parses as one, null when blank, otherwise the text as typed. */
export type Entered = number | string | null;

export interface FormValues {
  deviceId: string;
  deviceName: string;
  temperatureC: Entered;
  humidityPct: Entered;
  batteryPct: Entered;
  timestampMs: Entered;
  latitude: Entered;
  longitude: Entered;
}

/** Values for fields the form doesn't show; they replace the fixed example values. */
export interface PayloadOverrides {
  Light?: Record<string, unknown>;
  Accelerometer?: Record<string, unknown>;
  Location?: { Accuracy?: Record<string, unknown> };
}

export interface Preset {
  label: string;
  expects: string;
  values: Readonly<FormInput>;
  overrides?: PayloadOverrides;
}

/** Taken from the example in tive-incoming-schema.json. */
export const FORM_DEFAULTS: Readonly<FormInput> = Object.freeze({
  deviceId: '863257063350583',
  deviceName: 'A571992',
  temperatureC: '5.0',
  humidityPct: '38.7',
  batteryPct: '65',
  timestampMs: '',
  latitude: '40.810562',
  longitude: '-73.879285',
});

export const PRESETS: Readonly<Record<string, Preset>> = Object.freeze({
  'valid-cold-chain': { label: 'Valid cold chain', expects: 'stored', values: FORM_DEFAULTS },
  'zero-readings': {
    label: 'Zero readings',
    expects: 'stored, zeros kept',
    values: { ...FORM_DEFAULTS, temperatureC: '0', humidityPct: '0' },
    overrides: { Light: { Lux: 0 } },
  },
  'fractional-accuracy-battery': {
    label: 'Fractional accuracy and battery',
    expects: 'stored, 0.4 and 87.5 kept',
    values: { ...FORM_DEFAULTS, batteryPct: '87.5' },
    overrides: { Location: { Accuracy: { Meters: 0.4, Kilometers: 0.0004, Miles: 0.000249 } } },
  },
  'seconds-timestamp': {
    label: 'Seconds timestamp',
    expects: 'rejected · 400',
    values: { ...FORM_DEFAULTS, timestampMs: '1766491200' },
  },
  'invalid-coordinates': {
    label: 'Invalid coordinates',
    expects: 'rejected · 400',
    values: { ...FORM_DEFAULTS, latitude: '95' },
  },
});

// Own keys only, so `constructor` or a repeated parameter (an array) is just an unknown preset.
export function getPreset(name: unknown): Preset | undefined {
  return typeof name === 'string' && Object.hasOwn(PRESETS, name) ? PRESETS[name] : undefined;
}

/** Keeps the submitted text of every known field, so the form can be re-rendered as entered. */
export function formInput(body: unknown): FormInput {
  const fields = (body ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    FIELDS.map((field) => [field, typeof fields[field] === 'string' ? fields[field] : '']),
  ) as FormInput;
}

function entered(text: string): Entered {
  if (text.trim() === '') return null;
  const parsed = Number(text.trim());
  return Number.isFinite(parsed) ? parsed : text;
}

/** Nothing is checked: whatever is typed is sent, so the API's validation can be tried. */
export function parseForm(input: FormInput): FormValues {
  return {
    deviceId: input.deviceId,
    deviceName: input.deviceName,
    temperatureC: entered(input.temperatureC),
    humidityPct: entered(input.humidityPct),
    batteryPct: entered(input.batteryPct),
    timestampMs: entered(input.timestampMs),
    latitude: entered(input.latitude),
    longitude: entered(input.longitude),
  };
}

/** Epoch milliseconds as ISO-8601 UTC without milliseconds, or undefined when it isn't a valid time. */
export function utcIso(ms: unknown): string | undefined {
  if (typeof ms !== 'number') return undefined;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** A full Tive webhook payload; fields the form doesn't show are the schema example's values unless overridden. */
export function buildTivePayload(
  values: FormValues,
  now = Date.now(),
  overrides: PayloadOverrides = {},
): Record<string, unknown> {
  const celsius = values.temperatureC;
  return {
    EntityName: values.deviceName,
    EntryTimeEpoch: values.timestampMs ?? now,
    EntryTimeUtc: utcIso(values.timestampMs) ?? utcIso(now),
    Cellular: { SignalStrength: 'Poor', Dbm: -100 },
    Temperature: { Celsius: celsius, Fahrenheit: typeof celsius === 'number' ? (celsius * 9) / 5 + 32 : null },
    ProbeTemperature: null,
    Humidity: values.humidityPct === null ? null : { Percentage: values.humidityPct },
    Accelerometer: overrides.Accelerometer ?? { G: 0.990186, X: -0.5625, Y: -0.4375, Z: 0.6875 },
    Light: overrides.Light ?? { Lux: 0 },
    Battery:
      values.batteryPct === null ? null : { Percentage: values.batteryPct, Estimation: 'N/A', IsCharging: false },
    Shipment: {
      Id: 'CL-13686/PHARMA-SHIP/COLD-LOGISTICS',
      Description: null,
      DeviceId: '866088073468439',
      ShipFrom: {
        Latitude: 26.09891,
        Longitude: -98.18494,
        FormattedAddress: '1460 E Hi Line Rd, Pharr, TX 78577, USA',
      },
      ShipTo: {
        Latitude: 40.815468,
        Longitude: -73.8805,
        FormattedAddress: '772 Edgewater Rd, Bronx, NY 10474, USA',
      },
      Carrier: 'EXCALIBUR',
    },
    AccountId: 478,
    DeviceId: values.deviceId,
    DeviceName: values.deviceName,
    ShipmentId: 'CL-13686/PHARMA-SHIP/COLD-LOGISTICS',
    PublicShipmentId: '40X614N4WC',
    Location: {
      Latitude: values.latitude,
      Longitude: values.longitude,
      FormattedAddress: '114 Hunts Point Market, Bronx, NY 10474, USA',
      LocationMethod: 'wifi',
      Accuracy: overrides.Location?.Accuracy ?? { Meters: 23, Kilometers: 0.023, Miles: 0.014 },
      GeolocationSourceName: 'skyhook',
      CellTowerUsedCount: 1,
      WifiAccessPointUsedCount: 5,
    },
  };
}
