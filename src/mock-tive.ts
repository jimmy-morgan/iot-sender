export const FIELDS = ['deviceId', 'deviceName', 'temperatureC', 'humidityPct', 'batteryPct', 'latitude', 'longitude'] as const;

export type Field = (typeof FIELDS)[number];
export type FormInput = Record<Field, string>;
export type FieldErrors = Partial<Record<Field, string>>;

export interface FormValues {
  deviceId: string;
  deviceName: string;
  temperatureC: number | null;
  humidityPct: number | null;
  batteryPct: number | null;
  latitude: number;
  longitude: number;
}

/** Taken from the example in tive-incoming-schema.json. */
export const FORM_DEFAULTS: Readonly<FormInput> = Object.freeze({
  deviceId: '863257063350583',
  deviceName: 'A571992',
  temperatureC: '5.0',
  humidityPct: '38.7',
  batteryPct: '65',
  latitude: '40.810562',
  longitude: '-73.879285',
});

/** Keeps the submitted text of every known field, so the form can be re-rendered as entered. */
export function formInput(body: unknown): FormInput {
  const fields = (body ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    FIELDS.map((field) => [field, typeof fields[field] === 'string' ? fields[field] : '']),
  ) as FormInput;
}

export function parseForm(input: FormInput): { values: FormValues } | { errors: FieldErrors } {
  const errors: FieldErrors = {};

  const text = (field: Field): string => {
    const value = input[field].trim();
    if (value === '') errors[field] = 'Required';
    return value;
  };
  const number = (field: Field): number | null => {
    const value = input[field].trim();
    if (value === '') return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) errors[field] = 'Must be a number';
    return parsed;
  };
  const requiredNumber = (field: Field): number => {
    const value = number(field);
    if (value === null) errors[field] = 'Required';
    return value ?? 0;
  };

  const values: FormValues = {
    deviceId: text('deviceId'),
    deviceName: text('deviceName'),
    temperatureC: number('temperatureC'),
    humidityPct: number('humidityPct'),
    batteryPct: number('batteryPct'),
    latitude: requiredNumber('latitude'),
    longitude: requiredNumber('longitude'),
  };
  return Object.keys(errors).length > 0 ? { errors } : { values };
}

/** A full Tive webhook payload; fields the form doesn't show are the schema example's values. */
export function buildTivePayload(values: FormValues, now = Date.now()): Record<string, unknown> {
  const celsius = values.temperatureC;
  return {
    EntityName: values.deviceName,
    EntryTimeEpoch: now,
    EntryTimeUtc: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    Cellular: { SignalStrength: 'Poor', Dbm: -100 },
    Temperature: { Celsius: celsius, Fahrenheit: celsius === null ? null : (celsius * 9) / 5 + 32 },
    ProbeTemperature: null,
    Humidity: values.humidityPct === null ? null : { Percentage: values.humidityPct },
    Accelerometer: { G: 0.990186, X: -0.5625, Y: -0.4375, Z: 0.6875 },
    Light: { Lux: 0 },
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
      Accuracy: { Meters: 23, Kilometers: 0.023, Miles: 0.014 },
      GeolocationSourceName: 'skyhook',
      CellTowerUsedCount: 1,
      WifiAccessPointUsedCount: 5,
    },
  };
}
