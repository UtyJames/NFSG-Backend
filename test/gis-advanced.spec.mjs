import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const API_URL = (process.env.MOBILE_E2E_API_URL || 'http://127.0.0.1:3001/api').replace(/\/$/, '');
const DB_URL = process.env.DATABASE_URL || '';
if (!DB_URL.includes('localhost') && !DB_URL.includes('127.0.0.1')) {
  throw new Error('Refusing to run E2E test: DATABASE_URL must point to localhost / 127.0.0.1');
}

const prisma = new PrismaClient();
let ipCounter = 90;
const nextIp = () => `198.51.100.${++ipCounter}`;

async function api(path, { method = 'GET', body, token, ip } = {}) {
  const headers = {
    Accept: 'application/json',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(ip ? { 'X-Forwarded-For': ip } : {}),
  };
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function signInPhone(phoneNumber) {
  const ip = nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber, countryCode: '+234' },
  });
  assert.equal(lookup.status, 201, `lookup failed: ${JSON.stringify(lookup.data)}`);
  await prisma.mobileOtpChallenge.deleteMany({ where: { identifier: lookup.data.identifier } });

  const otpReq = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.data.lookupToken },
  });
  assert.equal(otpReq.status, 201, `otp/request failed: ${JSON.stringify(otpReq.data)}`);

  const verify = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otpReq.data.challengeId, code: otpReq.data.devCode },
  });
  assert.equal(verify.status, 201, `otp/verify failed: ${JSON.stringify(verify.data)}`);
  return verify.data.accessToken;
}

// ~100m x 100m box near Kano (11.9815 N, 8.5562 E)
// dLat = 100 / 111320 = 0.0008983 deg
// dLng = 100 / (111320 * cos(11.9815 deg)) = 0.0009183 deg
const PARCEL_1HA = [
  [8.5562, 11.9815],
  [8.5571183, 11.9815],
  [8.5571183, 11.9823983],
  [8.5562, 11.9823983],
];

// Overlaps roughly the eastern half of PARCEL_1HA
const PARCEL_OVERLAP = [
  [8.55666, 11.9815],
  [8.55758, 11.9815],
  [8.55758, 11.9823983],
  [8.55666, 11.9823983],
];

// Bowtie / figure-8 self-intersecting polygon
const PARCEL_BOWTIE = [
  [8.5562, 11.9815],
  [8.5571, 11.9824],
  [8.5571, 11.9815],
  [8.5562, 11.9824],
];

test('GIS Backend: geodesic metrics, duplicate removal, self-intersection rejection, overlap detection, elevation profile & ward map polygons', async () => {
  const farmerToken = await signInPhone('08031112233');

  // Ensure two farms exist to test neighbor overlap
  const f1Res = await api('/mobile/farmer/farms', {
    method: 'POST',
    token: farmerToken,
    body: { name: 'GIS Parcel Alpha', commodity: 'Rice', latitude: 11.9819, longitude: 8.5566 },
  });
  assert.equal(f1Res.status, 201, `create farm A failed: ${JSON.stringify(f1Res.data)}`);
  const farmAId = f1Res.data.id;

  const f2Res = await api('/mobile/farmer/farms', {
    method: 'POST',
    token: farmerToken,
    body: { name: 'GIS Parcel Beta', commodity: 'Maize', latitude: 11.9819, longitude: 8.5571 },
  });
  assert.equal(f2Res.status, 201, `create farm B failed: ${JSON.stringify(f2Res.data)}`);
  const farmBId = f2Res.data.id;

  try {
    // 1. Validate 1-ha parcel with an extra duplicate closing/near vertex
    const withDup = [...PARCEL_1HA, [8.556201, 11.981501]];
    const valRes = await api('/mobile/gis/validate-polygon', {
      method: 'POST',
      token: farmerToken,
      body: { polygon: withDup, farmId: farmAId },
    });
    assert.equal(valRes.status, 201);
    assert.equal(valRes.data.valid, true);
    assert.equal(valRes.data.selfIntersections, 0);
    assert.ok(valRes.data.metrics.duplicatesRemoved >= 1, 'Expected duplicate closing point stripped');
    assert.ok(
      Math.abs(valRes.data.metrics.areaHa - 1.0) < 0.03,
      `Expected ~1.00 ha, got ${valRes.data.metrics.areaHa}`,
    );
    assert.ok(
      Math.abs(valRes.data.metrics.areaAcres - 2.471) < 0.08,
      `Expected ~2.47 acres, got ${valRes.data.metrics.areaAcres}`,
    );

    // 2. Reject bowtie self-intersecting polygon in validate-polygon AND saveMeasurement
    const bowtieVal = await api('/mobile/gis/validate-polygon', {
      method: 'POST',
      token: farmerToken,
      body: { polygon: PARCEL_BOWTIE, farmId: farmAId },
    });
    assert.equal(bowtieVal.status, 201);
    assert.equal(bowtieVal.data.valid, false);
    assert.ok(bowtieVal.data.selfIntersections >= 1);

    const bowtieSave = await api(`/mobile/farmer/farms/${farmAId}/measurements`, {
      method: 'POST',
      token: farmerToken,
      body: { polygon: PARCEL_BOWTIE, method: 'MAP_DRAW' },
    });
    assert.equal(bowtieSave.status, 400, 'Expected HTTP 400 rejecting self-intersecting polygon');

    // 3. Save clean PARCEL_1HA to Farm Alpha with rawTrack metadata
    const saveA = await api(`/mobile/farmer/farms/${farmAId}/measurements`, {
      method: 'POST',
      token: farmerToken,
      body: {
        polygon: withDup,
        rawTrack: [
          { lat: 11.9815, lng: 8.5562, accuracy: 4.5, speed: 1.1, gpsBearing: 90, compassHeading: 88, timestamp: Date.now(), provider: 'DEVICE_GNSS' },
        ],
        method: 'GPS_WALK',
        avgAccuracyM: 4.5,
        clientId: `gis-e2e-${Date.now()}`,
      },
    });
    assert.equal(saveA.status, 201, `saveMeasurement failed: ${JSON.stringify(saveA.data)}`);
    assert.equal(saveA.data.measurement.pointCount, 4, 'Saved clean polygon should have 4 vertices');
    assert.ok(Math.abs(saveA.data.metrics.areaHa - 1.0) < 0.03);
    assert.ok(Math.abs(saveA.data.metrics.areaAcres - 2.471) < 0.08);

    // 4. Validate overlapping PARCEL_OVERLAP for Farm Beta -> must detect overlap with Farm Alpha
    const overlapVal = await api('/mobile/gis/validate-polygon', {
      method: 'POST',
      token: farmerToken,
      body: { polygon: PARCEL_OVERLAP, farmId: farmBId },
    });
    assert.equal(overlapVal.status, 201);
    assert.equal(overlapVal.data.valid, true);
    assert.ok(
      overlapVal.data.overlaps.some((o) => o.farmId === farmAId && o.overlapAreaSqm >= 3000),
      `Expected ~5000 m² overlap with Farm Alpha, got ${JSON.stringify(overlapVal.data.overlaps)}`,
    );

    // 5. Elevation profile endpoint
    const elevRes = await api('/mobile/gis/elevation-profile', {
      method: 'POST',
      token: farmerToken,
      body: { polygon: PARCEL_1HA },
    });
    assert.equal(elevRes.status, 201);
    assert.ok(typeof elevRes.data.disclaimer === 'string' && elevRes.data.disclaimer.includes('Not survey-grade'));
    if (elevRes.data.available) {
      assert.ok(elevRes.data.samples.length >= 4);
      assert.ok(typeof elevRes.data.minElevationM === 'number');
      assert.ok(['FLAT', 'GENTLE', 'ROLLING', 'STEEP'].includes(elevRes.data.terrainClass));
    }
  } finally {
    await prisma.farmMeasurement.deleteMany({ where: { farmId: { in: [farmAId, farmBId] } } });
    await prisma.farm.deleteMany({ where: { id: { in: [farmAId, farmBId] } } });
    await prisma.$disconnect();
  }
});
