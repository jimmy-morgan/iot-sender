import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildTivePayload,
  CONFLICT_DEVICE_ID,
  CONFLICT_TIMESTAMP_MS,
  FORM_DEFAULTS,
  getPreset,
  parseForm,
  PRESETS,
} from '../src/mock-tive.js';

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0, 0);

describe('parseForm', () => {
  it('parses the defaults', () => {
    expect(parseForm(FORM_DEFAULTS)).toEqual({
      deviceId: '863257063350583',
      deviceName: 'A571992',
      temperatureC: 5,
      humidityPct: 38.7,
      batteryPct: 65,
      timestampMs: null,
      latitude: 40.810562,
      longitude: -73.879285,
    });
  });

  it('sends device ID and name exactly as typed, blank and padded included', () => {
    expect(parseForm({ ...FORM_DEFAULTS, deviceId: '', deviceName: '  A571992 ' })).toMatchObject({
      deviceId: '',
      deviceName: '  A571992 ',
    });
  });

  it.each<[string, unknown]>([
    ['95', 95],
    [' 40.5 ', 40.5],
    ['abc', 'abc'],
    ['"91"', '"91"'],
    ['', null],
    ['   ', null],
  ])('sends latitude %j as %j', (typed, sent) => {
    expect(parseForm({ ...FORM_DEFAULTS, latitude: typed }).latitude).toEqual(sent);
  });

  it.each(['', '   '])('treats %j as blank, never 0', (value) => {
    expect(parseForm({ ...FORM_DEFAULTS, temperatureC: value, humidityPct: value, batteryPct: value })).toMatchObject({
      temperatureC: null,
      humidityPct: null,
      batteryPct: null,
    });
  });
});

describe('getPreset', () => {
  it.each(Object.keys(PRESETS))('finds %s', (name) => {
    expect(getPreset(name)).toBe(PRESETS[name]);
  });

  it.each<unknown>(['constructor', 'toString', '__proto__', ['zero-readings', 'seconds-timestamp'], undefined, 'nope'])(
    'treats %j as unknown',
    (name) => {
      expect(getPreset(name)).toBeUndefined();
    },
  );
});

describe('buildTivePayload', () => {
  it('builds the full Tive object from the defaults', () => {
    expect(buildTivePayload(parseForm(FORM_DEFAULTS), NOW)).toEqual({
      EntityName: 'A571992',
      EntryTimeEpoch: NOW,
      EntryTimeUtc: '2026-12-23T12:00:00Z',
      Cellular: { SignalStrength: 'Poor', Dbm: -100 },
      Temperature: { Celsius: 5, Fahrenheit: 41 },
      ProbeTemperature: null,
      Humidity: { Percentage: 38.7 },
      Accelerometer: { G: 0.990186, X: -0.5625, Y: -0.4375, Z: 0.6875 },
      Light: { Lux: 0 },
      Battery: { Percentage: 65, Estimation: 'N/A', IsCharging: false },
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
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      ShipmentId: 'CL-13686/PHARMA-SHIP/COLD-LOGISTICS',
      PublicShipmentId: '40X614N4WC',
      Location: {
        Latitude: 40.810562,
        Longitude: -73.879285,
        FormattedAddress: '114 Hunts Point Market, Bronx, NY 10474, USA',
        LocationMethod: 'wifi',
        Accuracy: { Meters: 23, Kilometers: 0.023, Miles: 0.014 },
        GeolocationSourceName: 'skyhook',
        CellTowerUsedCount: 1,
        WifiAccessPointUsedCount: 5,
      },
    });
  });

  it('sends null for blank readings', () => {
    const payload = buildTivePayload(
      parseForm({ ...FORM_DEFAULTS, temperatureC: '', humidityPct: '', batteryPct: '' }),
      NOW,
    );
    expect(payload).toMatchObject({ Temperature: { Celsius: null, Fahrenheit: null }, Humidity: null, Battery: null });
  });

  it('keeps 0 readings as 0', () => {
    const payload = buildTivePayload(
      parseForm({ ...FORM_DEFAULTS, temperatureC: '0', humidityPct: '0', batteryPct: '0' }),
      NOW,
    );
    expect(payload).toMatchObject({
      Temperature: { Celsius: 0, Fahrenheit: 32 },
      Humidity: { Percentage: 0 },
      Battery: { Percentage: 0 },
    });
  });

  it('sends a non-numeric Celsius as typed with a null Fahrenheit, never NaN', () => {
    const payload = buildTivePayload(parseForm({ ...FORM_DEFAULTS, temperatureC: 'abc' }), NOW);
    expect(payload.Temperature).toEqual({ Celsius: 'abc', Fahrenheit: null });
    expect(JSON.stringify(payload)).not.toContain('NaN');
  });

  it('sends non-numeric humidity and battery as typed in Percentage', () => {
    const payload = buildTivePayload(parseForm({ ...FORM_DEFAULTS, humidityPct: 'wet', batteryPct: 'full' }), NOW);
    expect(payload).toMatchObject({ Humidity: { Percentage: 'wet' }, Battery: { Percentage: 'full' } });
  });

  it('takes EntryTimeEpoch and EntryTimeUtc from the Timestamp field', () => {
    const payload = buildTivePayload(parseForm({ ...FORM_DEFAULTS, timestampMs: '1766491200000' }), NOW);
    expect(payload).toMatchObject({ EntryTimeEpoch: 1766491200000, EntryTimeUtc: '2025-12-23T12:00:00Z' });
  });

  it('sends a non-numeric Timestamp as typed, with EntryTimeUtc from the time of Send', () => {
    const payload = buildTivePayload(parseForm({ ...FORM_DEFAULTS, timestampMs: 'abc' }), NOW);
    expect(payload).toMatchObject({ EntryTimeEpoch: 'abc', EntryTimeUtc: '2026-12-23T12:00:00Z' });
  });

  it('falls back to the time of Send for EntryTimeUtc when the Timestamp is no valid date', () => {
    const payload = buildTivePayload(parseForm({ ...FORM_DEFAULTS, timestampMs: '1e20' }), NOW);
    expect(payload).toMatchObject({ EntryTimeEpoch: 1e20, EntryTimeUtc: '2026-12-23T12:00:00Z' });
  });

  it("applies each preset's values and payload overrides", () => {
    const payloadOf = (name: string) => {
      const preset = getPreset(name)!;
      return buildTivePayload(parseForm(preset.values), NOW, preset.overrides);
    };
    expect(payloadOf('zero-readings')).toMatchObject({
      Temperature: { Celsius: 0, Fahrenheit: 32 },
      Humidity: { Percentage: 0 },
      Light: { Lux: 0 },
    });
    expect(payloadOf('fractional-accuracy-battery')).toMatchObject({
      Battery: { Percentage: 87.5 },
      Location: { Accuracy: { Meters: 0.4, Kilometers: 0.0004, Miles: 0.000249 } },
    });
    expect(payloadOf('seconds-timestamp')).toMatchObject({ EntryTimeEpoch: 1766491200 });
    expect(payloadOf('invalid-coordinates')).toMatchObject({ Location: { Latitude: 95 } });
    expect(payloadOf('valid-cold-chain')).toEqual(buildTivePayload(parseForm(FORM_DEFAULTS), NOW));
  });

  it('the fractional preset now expects the rounded PAXAFE integers', () => {
    expect(getPreset('fractional-accuracy-battery')).toMatchObject({
      label: 'Fractional accuracy and battery (rounded)',
      expects: 'stored, accuracy 0.4 → 0, battery 87.5 → 88',
    });
  });

  it('the probe-sentinel preset sends the 327.67 sentinel probe reading', () => {
    const preset = getPreset('probe-sentinel')!;
    expect(preset.expects).toBe('stored, probe temperature nulled and flagged');
    expect(buildTivePayload(parseForm(preset.values), NOW, preset.overrides)).toMatchObject({
      ProbeTemperature: { Celsius: 327.67, Fahrenheit: 621.806 },
      Temperature: { Celsius: 5, Fahrenheit: 41 },
    });
  });

  it('the string-numbers preset sends Temperature as JSON strings and nothing else as a string', () => {
    const preset = getPreset('string-numbers')!;
    expect(preset.expects).toBe('rejected · 400, quarantined');
    const payload = buildTivePayload(parseForm(preset.values), NOW, preset.overrides);
    expect(payload.Temperature).toEqual({ Celsius: '10.5', Fahrenheit: '50.9' });
    expect(payload).toMatchObject({ EntryTimeEpoch: NOW, Humidity: { Percentage: 38.7 }, Location: { Latitude: 40.810562 } });
    expect(JSON.stringify(payload)).toContain('"Celsius":"10.5"');
  });

  it('asString leaves a blank or non-numeric field as it is', () => {
    const payload = buildTivePayload(parseForm({ ...FORM_DEFAULTS, temperatureC: '' }), NOW, { asString: ['temperatureC'] });
    expect(payload.Temperature).toEqual({ Celsius: null, Fahrenheit: null });
  });

  it('the conflicting-duplicate preset uses its own IMEI and timestamp, which no sample shares', () => {
    const preset = getPreset('conflicting-duplicate')!;
    expect(preset.expects).toBe('stored the first time; sent again with another value: conflict');
    expect(preset.note).toContain('conflict');
    expect(buildTivePayload(parseForm(preset.values), NOW, preset.overrides)).toMatchObject({
      DeviceId: CONFLICT_DEVICE_ID,
      EntryTimeEpoch: CONFLICT_TIMESTAMP_MS,
      EntryTimeUtc: '2025-02-11T18:53:20Z',
      Temperature: { Celsius: 7.25 },
    });
    const samples = JSON.parse(readFileSync(new URL('../samples/sample-tive-payloads.json', import.meta.url), 'utf8')) as unknown;
    const text = JSON.stringify(samples);
    expect(text).not.toContain(CONFLICT_DEVICE_ID);
    expect(text).not.toContain(String(CONFLICT_TIMESTAMP_MS));
  });

  it('applies whole-object overrides and keeps every schema field present', () => {
    const payload = buildTivePayload(parseForm(FORM_DEFAULTS), NOW, {
      Cellular: { SignalStrength: 'Good', Dbm: -70 },
      Battery: { Estimation: 'Weeks' },
      ShipmentId: 'S-1',
      Location: { LocationMethod: 'gps', FormattedAddress: null, CellTowerUsedCount: 0 },
    });
    expect(Object.keys(payload)).toEqual(Object.keys(buildTivePayload(parseForm(FORM_DEFAULTS), NOW)));
    expect(payload).toMatchObject({
      Cellular: { SignalStrength: 'Good', Dbm: -70 },
      Battery: { Percentage: 65, Estimation: 'Weeks', IsCharging: false },
      ShipmentId: 'S-1',
      Location: { LocationMethod: 'gps', FormattedAddress: null, CellTowerUsedCount: 0, WifiAccessPointUsedCount: 5 },
    });
  });

  it('uses the submit time, so each submit is a new reading', () => {
    const values = parseForm(FORM_DEFAULTS);
    expect(buildTivePayload(values, NOW).EntryTimeEpoch).not.toBe(buildTivePayload(values, NOW + 1).EntryTimeEpoch);
  });
});
