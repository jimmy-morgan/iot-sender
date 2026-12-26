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

type JsonObject = Record<string, unknown>;

/** Values for fields the form doesn't show; they replace the fixed example values. */
export interface PayloadOverrides {
  Cellular?: JsonObject;
  ProbeTemperature?: JsonObject | null;
  Accelerometer?: JsonObject;
  Light?: JsonObject;
  Battery?: { Estimation?: string; IsCharging?: boolean };
  Shipment?: JsonObject;
  ShipmentId?: string;
  PublicShipmentId?: string;
  Location?: {
    FormattedAddress?: string | null;
    LocationMethod?: string;
    Accuracy?: JsonObject;
    GeolocationSourceName?: string;
    CellTowerUsedCount?: number;
    WifiAccessPointUsedCount?: number;
  };
  /** Numeric fields sent as JSON strings of their number ("10.5" instead of 10.5), as some senders do. */
  asString?: readonly Field[];
}

export interface Preset {
  label: string;
  expects: string;
  values: Readonly<FormInput>;
  overrides?: PayloadOverrides;
  /** Shown under the form when the preset is chosen. */
  note?: string;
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

// A device and time no sample uses, so the demo and Send all samples never change each other's outcomes.
export const CONFLICT_DEVICE_ID = '863257063359999';
export const CONFLICT_TIMESTAMP_MS = 1_739_300_000_000;

export const PRESETS: Readonly<Record<string, Preset>> = Object.freeze({
  'valid-cold-chain': { label: 'Valid cold chain', expects: 'stored', values: FORM_DEFAULTS },
  'zero-readings': {
    label: 'Zero readings',
    expects: 'stored, zeros kept',
    values: { ...FORM_DEFAULTS, temperatureC: '0', humidityPct: '0' },
    overrides: { Light: { Lux: 0 } },
  },
  'fractional-accuracy-battery': {
    label: 'Fractional accuracy and battery (rounded)',
    expects: 'stored, accuracy 0.4 → 0, battery 87.5 → 88',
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
  'probe-sentinel': {
    label: 'Probe temperature sentinel',
    expects: 'stored, probe temperature nulled and flagged',
    values: FORM_DEFAULTS,
    overrides: { ProbeTemperature: { Celsius: 327.67, Fahrenheit: 621.806 } },
  },
  'string-numbers': {
    label: 'Numbers sent as strings',
    expects: 'rejected · 400, quarantined',
    values: { ...FORM_DEFAULTS, temperatureC: '10.5' },
    overrides: { asString: ['temperatureC'] },
    note: 'Temperature.Celsius and Fahrenheit are sent as JSON strings ("10.5"), like the Standard Temperature Shipment Update sample.',
  },
  'conflicting-duplicate': {
    label: 'Conflicting duplicate',
    expects: 'stored the first time; sent again with another value: conflict',
    values: {
      ...FORM_DEFAULTS,
      deviceId: CONFLICT_DEVICE_ID,
      temperatureC: '7.25',
      timestampMs: String(CONFLICT_TIMESTAMP_MS),
    },
    note:
      'Send it, then change the temperature and send it twice more: a different temperature for the same IMEI and timestamp shows the conflict outcome, the same one shows the duplicate. It uses its own IMEI and timestamp, so it never affects Send all samples.',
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
  const asString = (field: Field, value: Entered) =>
    overrides.asString?.includes(field) && typeof value === 'number' ? String(value) : value;
  const celsius = values.temperatureC;
  const fahrenheit = typeof celsius === 'number' ? (celsius * 9) / 5 + 32 : null;
  const location = overrides.Location ?? {};
  return {
    EntityName: values.deviceName,
    EntryTimeEpoch: asString('timestampMs', values.timestampMs ?? now),
    EntryTimeUtc: utcIso(values.timestampMs) ?? utcIso(now),
    Cellular: overrides.Cellular ?? { SignalStrength: 'Poor', Dbm: -100 },
    Temperature: { Celsius: asString('temperatureC', celsius), Fahrenheit: asString('temperatureC', fahrenheit) },
    ProbeTemperature: overrides.ProbeTemperature ?? null,
    Humidity: values.humidityPct === null ? null : { Percentage: asString('humidityPct', values.humidityPct) },
    Accelerometer: overrides.Accelerometer ?? { G: 0.990186, X: -0.5625, Y: -0.4375, Z: 0.6875 },
    Light: overrides.Light ?? { Lux: 0 },
    Battery:
      values.batteryPct === null
        ? null
        : {
            Percentage: asString('batteryPct', values.batteryPct),
            Estimation: overrides.Battery?.Estimation ?? 'N/A',
            IsCharging: overrides.Battery?.IsCharging ?? false,
          },
    Shipment: overrides.Shipment ?? {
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
    ShipmentId: overrides.ShipmentId ?? 'CL-13686/PHARMA-SHIP/COLD-LOGISTICS',
    PublicShipmentId: overrides.PublicShipmentId ?? '40X614N4WC',
    Location: {
      Latitude: asString('latitude', values.latitude),
      Longitude: asString('longitude', values.longitude),
      FormattedAddress:
        location.FormattedAddress === undefined ? '114 Hunts Point Market, Bronx, NY 10474, USA' : location.FormattedAddress,
      LocationMethod: location.LocationMethod ?? 'wifi',
      Accuracy: location.Accuracy ?? { Meters: 23, Kilometers: 0.023, Miles: 0.014 },
      GeolocationSourceName: location.GeolocationSourceName ?? 'skyhook',
      CellTowerUsedCount: location.CellTowerUsedCount ?? 1,
      WifiAccessPointUsedCount: location.WifiAccessPointUsedCount ?? 5,
    },
  };
}
