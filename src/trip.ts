import { buildTivePayload } from './mock-tive.js';

export interface Point {
  latitude: number;
  longitude: number;
}

export interface TripOptions {
  deviceId: string;
  deviceName: string;
  readings: number;
  intervalMinutes: number;
  start: Point;
  end: Point;
  baseTemperatureC: number;
  excursion: boolean;
  seed: number;
}

export const TRIP_FIELDS = [
  'tripDeviceId',
  'tripDeviceName',
  'tripReadings',
  'tripIntervalMinutes',
  'tripStartLatitude',
  'tripStartLongitude',
  'tripEndLatitude',
  'tripEndLongitude',
  'tripBaseTemperatureC',
  'tripExcursion',
  'tripSeed',
] as const;

export type TripField = (typeof TRIP_FIELDS)[number];
export type TripInput = Record<TripField, string>;

export const MAX_TRIP_READINGS = 50;
export const MAX_INTERVAL_MINUTES = 1440;
export const EXCURSION_THRESHOLD_C = 8;

/** Boston to Atlanta, the ShipFrom and ShipTo of the vaccine samples. */
export const TRIP_DEFAULTS: Readonly<TripInput> = Object.freeze({
  tripDeviceId: '864475040512345',
  tripDeviceName: 'TRIP-001',
  tripReadings: '10',
  tripIntervalMinutes: '15',
  tripStartLatitude: '42.3601',
  tripStartLongitude: '-71.0589',
  tripEndLatitude: '33.749',
  tripEndLongitude: '-84.388',
  tripBaseTemperatureC: '5',
  tripExcursion: '',
  tripSeed: '',
});

export function tripInput(body: unknown): TripInput {
  const fields = (body ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    TRIP_FIELDS.map((field) => [field, typeof fields[field] === 'string' ? fields[field] : '']),
  ) as TripInput;
}

export type TripParse = { ok: true; options: TripOptions } | { ok: false; errors: string[] };

/** Unlike the single-reading form, a trip is checked: it exists to produce realistic, valid data. */
export function parseTripInput(input: TripInput, now: number): TripParse {
  const errors: string[] = [];
  const number = (field: TripField, label: string, min: number, max: number, integer = false): number => {
    const text = input[field].trim();
    const value = Number(text);
    if (text === '' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      errors.push(`${label} must be ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}`);
    }
    return value;
  };
  // Unlike the single-payload form, which lets anything through to exercise validation, a trip is meant to be
  // valid data, so a device the API would reject is caught here rather than in every generated reading.
  const deviceId = input.tripDeviceId.trim();
  if (!/^\d{15}$/.test(deviceId)) errors.push('Device IMEI must be 15 digits');
  const deviceName = input.tripDeviceName.trim();
  if (deviceName === '' || deviceName.length > 255 || !deviceName.isWellFormed() || deviceName.includes('\0')) {
    errors.push('Device name must be 1 to 255 characters, without NUL');
  }
  const readings = number('tripReadings', 'Readings', 1, MAX_TRIP_READINGS, true);
  const intervalMinutes = number('tripIntervalMinutes', 'Interval', 1, MAX_INTERVAL_MINUTES);
  const start = {
    latitude: number('tripStartLatitude', 'Start latitude', -90, 90),
    longitude: number('tripStartLongitude', 'Start longitude', -180, 180),
  };
  const end = {
    latitude: number('tripEndLatitude', 'End latitude', -90, 90),
    longitude: number('tripEndLongitude', 'End longitude', -180, 180),
  };
  const baseTemperatureC = number('tripBaseTemperatureC', 'Base temperature', -80, 60);
  const seed = input.tripSeed.trim() === '' ? now % 2 ** 32 : number('tripSeed', 'Seed', 0, 2 ** 32 - 1, true);
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    options: {
      deviceId,
      deviceName,
      readings,
      intervalMinutes,
      start,
      end,
      baseTemperatureC,
      excursion: input.tripExcursion !== '',
      seed,
    },
  };
}

export function tripShipmentId(seed: number): string {
  return `TRIP-${seed}`;
}

/** mulberry32: a small seeded PRNG, so a trip is reproducible from its seed. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const fahrenheit = (celsius: number) => round((celsius * 9) / 5 + 32, 3);

function signalStrength(dbm: number): string {
  if (dbm >= -85) return 'Good';
  if (dbm >= -100) return 'Fair';
  return 'Poor';
}

type Method = 'gps' | 'wifi' | 'cell';

function locationFix(method: Method, random: () => number) {
  const meters =
    method === 'gps'
      ? 3 + Math.floor(random() * 13)
      : method === 'wifi'
        ? 15 + Math.floor(random() * 46)
        : 300 + Math.floor(random() * 1701);
  return {
    LocationMethod: method,
    Accuracy: { Meters: meters, Kilometers: round(meters / 1000, 3), Miles: round(meters / 1609.344, 3) },
    GeolocationSourceName: method === 'gps' ? 'gnss' : method === 'wifi' ? 'skyhook' : 'cell-triangulation',
    CellTowerUsedCount: method === 'gps' ? 0 : method === 'wifi' ? 1 : 2 + Math.floor(random() * 3),
    WifiAccessPointUsedCount: method === 'wifi' ? 3 + Math.floor(random() * 6) : 0,
  };
}

/** The indexes of the readings that drift above 8 °C: three in the middle of the trip (fewer on a short trip). */
export function excursionIndexes(readings: number): number[] {
  const length = Math.min(3, readings);
  const first = clamp(Math.floor(readings / 2) - 1, 0, readings - length);
  return Array.from({ length }, (_, index) => first + index);
}

/**
 * N full Tive payloads for one device on one shipment, `intervalMinutes` apart and ending at `endMs` (rounded down
 * to the second). The same options and end time always give the same payloads.
 */
export function generateTrip(options: TripOptions, endMs: number): Record<string, unknown>[] {
  const random = seededRandom(options.seed);
  const between = (min: number, max: number) => min + random() * (max - min);
  const { readings, start, end } = options;
  const lastMs = Math.floor(endMs / 1000) * 1000;
  const intervalMs = Math.round(options.intervalMinutes * 60_000);
  const excursion = new Set(options.excursion ? excursionIndexes(readings) : []);
  const shipmentId = tripShipmentId(options.seed);
  const shipment = {
    Id: shipmentId,
    Description: 'Simulated cold chain trip',
    DeviceId: options.deviceId,
    ShipFrom: { Latitude: start.latitude, Longitude: start.longitude, FormattedAddress: null },
    ShipTo: { Latitude: end.latitude, Longitude: end.longitude, FormattedAddress: null },
    Carrier: 'MOCK-COLD',
  };

  let drift = 0;
  let humidity = between(35, 50);
  let battery = between(90, 100);
  const payloads: Record<string, unknown>[] = [];
  for (let index = 0; index < readings; index++) {
    const fraction = readings === 1 ? 1 : index / (readings - 1);
    const latitude = round(clamp(start.latitude + (end.latitude - start.latitude) * fraction + between(-0.002, 0.002), -90, 90), 6);
    const longitude = round(
      clamp(start.longitude + (end.longitude - start.longitude) * fraction + between(-0.002, 0.002), -180, 180),
      6,
    );

    drift = clamp(drift + between(-0.15, 0.15), -1, 1);
    const celsius = round(excursion.has(index) ? between(8.5, 10.5) : options.baseTemperatureC + drift, 2);
    const probe = round(celsius - between(0.05, 0.3), 2);
    humidity = clamp(humidity + between(-1.5, 1.5), 20, 80);
    if (index > 0) battery = Math.max(1, battery - between(0.2, 0.6));

    const roll = random();
    const method: Method = roll < 0.7 ? 'gps' : roll < 0.9 ? 'wifi' : 'cell';
    const dbm = Math.round(between(-115, -65));
    const [x, y] = [round(between(-0.06, 0.06), 4), round(between(-0.06, 0.06), 4)];
    const z = round(between(0.97, 1.03), 4);
    const opened = index === 0 || index === readings - 1;
    const timestamp = lastMs - (readings - 1 - index) * intervalMs;

    payloads.push(
      buildTivePayload(
        {
          deviceId: options.deviceId,
          deviceName: options.deviceName,
          temperatureC: celsius,
          humidityPct: round(humidity, 1),
          batteryPct: Math.round(battery),
          timestampMs: timestamp,
          latitude,
          longitude,
        },
        timestamp,
        {
          Cellular: { SignalStrength: signalStrength(dbm), Dbm: dbm },
          ProbeTemperature: { Celsius: probe, Fahrenheit: fahrenheit(probe) },
          Accelerometer: { G: round(Math.hypot(x, y, z), 6), X: x, Y: y, Z: z },
          Light: { Lux: opened ? Math.round(between(120, 400)) : 0 },
          Battery: { Estimation: 'Weeks', IsCharging: false },
          Shipment: shipment,
          ShipmentId: shipmentId,
          PublicShipmentId: `T${options.seed.toString(36).toUpperCase().padStart(9, '0')}`,
          Location: { FormattedAddress: null, ...locationFix(method, random) },
        },
      ),
    );
  }
  return payloads;
}
