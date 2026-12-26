import { describe, expect, it } from 'vitest';
import { buildTivePayload, FORM_DEFAULTS, parseForm } from '../src/mock-tive.js';
import {
  excursionIndexes,
  generateTrip,
  parseTripInput,
  seededRandom,
  TRIP_DEFAULTS,
  type TripOptions,
} from '../src/trip.js';

const NOW = Date.UTC(2026, 11, 24, 12, 0, 30, 456);

interface TripPayload {
  DeviceId: string;
  DeviceName: string;
  EntryTimeEpoch: number;
  EntryTimeUtc: string;
  Cellular: { SignalStrength: string; Dbm: number };
  Temperature: { Celsius: number; Fahrenheit: number };
  ProbeTemperature: { Celsius: number; Fahrenheit: number };
  Humidity: { Percentage: number };
  Accelerometer: { G: number; X: number; Y: number; Z: number };
  Light: { Lux: number };
  Battery: { Percentage: number };
  ShipmentId: string;
  Location: {
    Latitude: number;
    Longitude: number;
    LocationMethod: string;
    Accuracy: { Meters: number; Kilometers: number; Miles: number };
    CellTowerUsedCount: number;
    WifiAccessPointUsedCount: number;
  };
}

function options(overrides: Partial<TripOptions> = {}): TripOptions {
  const parsed = parseTripInput({ ...TRIP_DEFAULTS, tripSeed: '42' }, NOW);
  if (!parsed.ok) throw new Error(parsed.errors.join());
  return { ...parsed.options, ...overrides };
}

const trip = (overrides: Partial<TripOptions> = {}) =>
  generateTrip(options(overrides), NOW) as unknown as TripPayload[];

describe('parseTripInput', () => {
  it('parses the defaults: Boston to Atlanta, 10 readings 15 minutes apart at 5 °C', () => {
    expect(parseTripInput({ ...TRIP_DEFAULTS, tripSeed: '42' }, NOW)).toEqual({
      ok: true,
      options: {
        deviceId: '864475040512345',
        deviceName: 'TRIP-001',
        readings: 10,
        intervalMinutes: 15,
        start: { latitude: 42.3601, longitude: -71.0589 },
        end: { latitude: 33.749, longitude: -84.388 },
        baseTemperatureC: 5,
        excursion: false,
        seed: 42,
      },
    });
  });

  it('derives the seed from the time when blank and reads the excursion checkbox', () => {
    const parsed = parseTripInput({ ...TRIP_DEFAULTS, tripExcursion: 'on' }, NOW);
    expect(parsed).toMatchObject({ ok: true, options: { seed: NOW % 2 ** 32, excursion: true } });
  });

  it.each([
    ['tripReadings', '0', 'Readings'],
    ['tripReadings', '51', 'Readings'],
    ['tripReadings', '2.5', 'Readings'],
    ['tripIntervalMinutes', '0', 'Interval'],
    ['tripStartLatitude', '91', 'Start latitude'],
    ['tripEndLongitude', '-181', 'End longitude'],
    ['tripBaseTemperatureC', 'cold', 'Base temperature'],
    ['tripSeed', '-1', 'Seed'],
    ['tripDeviceId', ' ', 'Device IMEI'],
    ['tripDeviceId', 'wrong', 'Device IMEI'],
    ['tripDeviceId', '86447504051234', 'Device IMEI'],
    ['tripDeviceName', '  ', 'Device name'],
    ['tripDeviceName', 'A\u0000B', 'Device name'],
    ['tripDeviceName', 'x'.repeat(256), 'Device name'],
  ])('rejects %s=%j', (field, value, label) => {
    const parsed = parseTripInput({ ...TRIP_DEFAULTS, [field]: value }, NOW);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.errors.join()).toContain(label);
  });
});

describe('seededRandom', () => {
  it('repeats for a seed, differs across seeds, and stays in [0, 1)', () => {
    const take = (seed: number) => Array.from({ length: 100 }, seededRandom(seed));
    expect(take(7)).toEqual(take(7));
    expect(take(7)).not.toEqual(take(8));
    expect(take(7).every((value) => value >= 0 && value < 1)).toBe(true);
  });
});

describe('generateTrip', () => {
  it('is deterministic for a seed and end time, and differs for another seed', () => {
    expect(trip()).toEqual(trip());
    expect(JSON.stringify(trip({ seed: 43 }))).not.toBe(JSON.stringify(trip()));
  });

  it('generates N full Tive payloads with every field the form builder sends', () => {
    const keys = Object.keys(buildTivePayload(parseForm(FORM_DEFAULTS), NOW));
    const payloads = trip({ readings: 25 });
    expect(payloads).toHaveLength(25);
    for (const payload of payloads) {
      expect(Object.keys(payload)).toEqual(keys);
      expect(payload).toMatchObject({ DeviceId: '864475040512345', DeviceName: 'TRIP-001', ShipmentId: 'TRIP-42' });
      expect(payload.Temperature.Celsius).toEqual(expect.any(Number));
      expect(payload.ProbeTemperature.Celsius).toEqual(expect.any(Number));
    }
  });

  it('spaces millisecond timestamps by the interval, strictly increasing and ending at now (to the second)', () => {
    const payloads = trip({ readings: 12, intervalMinutes: 15 });
    const times = payloads.map((payload) => payload.EntryTimeEpoch);
    expect(times.at(-1)).toBe(Math.floor(NOW / 1000) * 1000);
    for (const [index, time] of times.entries()) {
      expect(Number.isInteger(time)).toBe(true);
      expect(time).toBeGreaterThanOrEqual(1e12);
      if (index > 0) expect(time - times[index - 1]!).toBe(15 * 60_000);
      expect(payloads[index]!.EntryTimeUtc).toBe(new Date(time).toISOString().replace('.000Z', 'Z'));
    }
  });

  it('moves from start to end with small jitter and coordinates in range', () => {
    const payloads = trip({ readings: 50 });
    const first = payloads[0]!.Location;
    const last = payloads.at(-1)!.Location;
    expect(Math.abs(first.Latitude - 42.3601)).toBeLessThanOrEqual(0.002);
    expect(Math.abs(last.Longitude + 84.388)).toBeLessThanOrEqual(0.002);
    for (const { Location } of payloads) {
      expect(Location.Latitude).toBeGreaterThanOrEqual(33.7);
      expect(Location.Latitude).toBeLessThanOrEqual(42.4);
      expect(Location.Longitude).toBeGreaterThanOrEqual(-84.4);
      expect(Location.Longitude).toBeLessThanOrEqual(-71);
    }
    const edge = generateTrip(
      options({ readings: 20, start: { latitude: 90, longitude: 180 }, end: { latitude: -90, longitude: -180 } }),
      NOW,
    ) as unknown as TripPayload[];
    for (const { Location } of edge) {
      expect(Math.abs(Location.Latitude)).toBeLessThanOrEqual(90);
      expect(Math.abs(Location.Longitude)).toBeLessThanOrEqual(180);
    }
  });

  it('keeps temperature near the base without an excursion, and plausible readings everywhere', () => {
    const payloads = trip({ readings: 50 });
    let battery = Infinity;
    for (const payload of payloads) {
      expect(Math.abs(payload.Temperature.Celsius - 5)).toBeLessThanOrEqual(1);
      expect(payload.ProbeTemperature.Celsius).toBeLessThan(payload.Temperature.Celsius);
      expect(payload.Humidity.Percentage).toBeGreaterThanOrEqual(20);
      expect(payload.Humidity.Percentage).toBeLessThanOrEqual(80);
      expect(payload.Light.Lux).toBeGreaterThanOrEqual(0);
      expect(payload.Accelerometer.G).toBeCloseTo(
        Math.hypot(payload.Accelerometer.X, payload.Accelerometer.Y, payload.Accelerometer.Z),
        5,
      );
      expect(payload.Cellular.Dbm).toBeGreaterThanOrEqual(-150);
      expect(payload.Cellular.Dbm).toBeLessThanOrEqual(-50);
      expect(['Poor', 'Fair', 'Good']).toContain(payload.Cellular.SignalStrength);
      expect(Number.isInteger(payload.Battery.Percentage)).toBe(true);
      expect(payload.Battery.Percentage).toBeLessThanOrEqual(battery);
      battery = payload.Battery.Percentage;
    }
    expect(payloads.some((payload) => payload.Temperature.Celsius > 8)).toBe(false);
  });

  it('an excursion drifts three consecutive readings above 8 °C', () => {
    const payloads = trip({ readings: 10, excursion: true });
    const above = payloads.flatMap((payload, index) => (payload.Temperature.Celsius > 8 ? [index] : []));
    expect(above).toEqual(excursionIndexes(10));
    expect(above).toEqual([4, 5, 6]);
    expect(excursionIndexes(1)).toEqual([0]);
    expect(excursionIndexes(2)).toEqual([0, 1]);
  });

  it('cycles location methods with matching accuracy and source counts, mostly GPS', () => {
    const payloads = trip({ readings: 50 });
    const methods = payloads.map((payload) => payload.Location.LocationMethod);
    expect(methods.filter((method) => method === 'gps').length).toBeGreaterThan(25);
    expect(new Set(methods).size).toBeGreaterThan(1);
    for (const { Location } of payloads) {
      const { Meters, Kilometers, Miles } = Location.Accuracy;
      expect(Kilometers).toBeCloseTo(Meters / 1000, 3);
      expect(Miles).toBeCloseTo(Meters / 1609.344, 3);
      if (Location.LocationMethod === 'gps') {
        expect(Meters).toBeLessThanOrEqual(15);
        expect([Location.CellTowerUsedCount, Location.WifiAccessPointUsedCount]).toEqual([0, 0]);
      } else if (Location.LocationMethod === 'wifi') {
        expect(Location.WifiAccessPointUsedCount).toBeGreaterThanOrEqual(3);
      } else {
        expect(Location.LocationMethod).toBe('cell');
        expect(Meters).toBeGreaterThanOrEqual(300);
        expect(Location.CellTowerUsedCount).toBeGreaterThanOrEqual(2);
        expect(Location.WifiAccessPointUsedCount).toBe(0);
      }
    }
  });

  it('places a single reading at the end point', () => {
    const [only] = trip({ readings: 1 });
    expect(Math.abs(only!.Location.Latitude - 33.749)).toBeLessThanOrEqual(0.002);
  });
});
