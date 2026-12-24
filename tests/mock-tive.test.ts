import { describe, expect, it } from 'vitest';
import { buildTivePayload, FORM_DEFAULTS, parseForm, type FormInput, type FormValues } from '../src/mock-tive.js';

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0, 0);

function valuesOf(input: FormInput): FormValues {
  const parsed = parseForm(input);
  if ('errors' in parsed) throw new Error(JSON.stringify(parsed.errors));
  return parsed.values;
}

function errorsOf(overrides: Partial<FormInput>) {
  const parsed = parseForm({ ...FORM_DEFAULTS, ...overrides });
  return 'errors' in parsed ? parsed.errors : {};
}

describe('parseForm', () => {
  it('parses the defaults', () => {
    expect(valuesOf(FORM_DEFAULTS)).toEqual({
      deviceId: '863257063350583',
      deviceName: 'A571992',
      temperatureC: 5,
      humidityPct: 38.7,
      batteryPct: 65,
      latitude: 40.810562,
      longitude: -73.879285,
    });
  });

  it.each(['deviceId', 'deviceName', 'latitude', 'longitude'] as const)('requires %s', (field) => {
    expect(errorsOf({ [field]: '  ' })).toEqual({ [field]: 'Required' });
  });

  it.each(['warm', '1e', 'NaN'])('rejects %j in a numeric field', (value) => {
    expect(errorsOf({ temperatureC: value, latitude: value })).toEqual({
      temperatureC: 'Must be a number',
      latitude: 'Must be a number',
    });
  });

  it.each(['', '   '])('treats %j as blank, never 0', (value) => {
    expect(valuesOf({ ...FORM_DEFAULTS, temperatureC: value, humidityPct: value, batteryPct: value })).toMatchObject({
      temperatureC: null,
      humidityPct: null,
      batteryPct: null,
    });
  });

  it('passes out-of-range values and a 14-digit IMEI through unchanged', () => {
    expect(valuesOf({ ...FORM_DEFAULTS, latitude: '95', deviceId: '86325706335058' })).toMatchObject({
      latitude: 95,
      deviceId: '86325706335058',
    });
  });
});

describe('buildTivePayload', () => {
  it('builds the full Tive object from the defaults', () => {
    expect(buildTivePayload(valuesOf(FORM_DEFAULTS), NOW)).toEqual({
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
      valuesOf({ ...FORM_DEFAULTS, temperatureC: '', humidityPct: '', batteryPct: '' }),
      NOW,
    );
    expect(payload).toMatchObject({ Temperature: { Celsius: null, Fahrenheit: null }, Humidity: null, Battery: null });
  });

  it('keeps 0 readings as 0', () => {
    const payload = buildTivePayload(
      valuesOf({ ...FORM_DEFAULTS, temperatureC: '0', humidityPct: '0', batteryPct: '0' }),
      NOW,
    );
    expect(payload).toMatchObject({
      Temperature: { Celsius: 0, Fahrenheit: 32 },
      Humidity: { Percentage: 0 },
      Battery: { Percentage: 0 },
    });
  });

  it('uses the submit time, so each submit is a new reading', () => {
    const values = valuesOf(FORM_DEFAULTS);
    expect(buildTivePayload(values, NOW).EntryTimeEpoch).not.toBe(buildTivePayload(values, NOW + 1).EntryTimeEpoch);
  });
});
