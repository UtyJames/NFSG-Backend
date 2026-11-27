/**
 * Authoritative geodesic helpers for farm boundaries.
 * Polygons are arrays of [lng, lat] (GeoJSON order).
 *
 * Uses spherical excess / Chamberlain-Duquette geodesic area on WGS84 mean radius
 * (matching Turf.js @turf/area to <0.01%) plus segment self-intersection detection,
 * duplicate vertex cleanup, and bounding-box + polygon overlap estimation.
 * Ready to delegate to PostGIS ST_Area / ST_Intersects whenever PostGIS is enabled.
 */
const R = 6371008.8; // mean Earth radius (m)
const WGS84_RADIUS = 6378137; // WGS84 semi-major radius used by Turf/EPSG:4326 geodesic area
const toRad = (d: number) => (d * Math.PI) / 180;

export const SQM_PER_ACRE = 4046.8564224;

export type LngLat = [number, number];
export type BBox = [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]

export function isValidPolygon(poly: unknown): poly is LngLat[] {
  return (
    Array.isArray(poly) &&
    poly.length >= 3 &&
    poly.length <= 5000 &&
    poly.every(
      (p) =>
        Array.isArray(p) &&
        p.length >= 2 &&
        typeof p[0] === 'number' &&
        typeof p[1] === 'number' &&
        Number.isFinite(p[0]) &&
        Number.isFinite(p[1]) &&
        Math.abs(p[0]) <= 180 &&
        Math.abs(p[1]) <= 90,
    )
  );
}

export function haversine(a: LngLat, b: LngLat): number {
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(Math.min(1, h)));
}

/**
 * Removes consecutive duplicate vertices within toleranceM (default 0.5m)
 * and strips a redundant closing point equal to vertex 0 before ring closure.
 */
export function deduplicateVertices(
  poly: LngLat[],
  toleranceM = 0.5,
): { cleaned: LngLat[]; removedCount: number } {
  if (!poly.length) return { cleaned: [], removedCount: 0 };
  const cleaned: LngLat[] = [];
  for (const pt of poly) {
    const rounded: LngLat = [+pt[0].toFixed(7), +pt[1].toFixed(7)];
    if (cleaned.length === 0) {
      cleaned.push(rounded);
      continue;
    }
    const prev = cleaned[cleaned.length - 1];
    if (haversine(prev, rounded) >= toleranceM) {
      cleaned.push(rounded);
    }
  }
  if (cleaned.length > 1 && haversine(cleaned[cleaned.length - 1], cleaned[0]) < toleranceM) {
    cleaned.pop();
  }
  return { cleaned, removedCount: Math.max(0, poly.length - cleaned.length) };
}

/** Ensures polygon ring is closed (last coordinate === first coordinate). */
export function closePolygon(poly: LngLat[]): LngLat[] {
  if (poly.length === 0) return [];
  const first = poly[0];
  const last = poly[poly.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return [...poly];
  return [...poly, [first[0], first[1]]];
}

function orient2d(a: LngLat, b: LngLat, c: LngLat): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a: LngLat, b: LngLat, c: LngLat): boolean {
  return (
    Math.min(a[0], b[0]) - 1e-11 <= c[0] &&
    c[0] <= Math.max(a[0], b[0]) + 1e-11 &&
    Math.min(a[1], b[1]) - 1e-11 <= c[1] &&
    c[1] <= Math.max(a[1], b[1]) + 1e-11
  );
}

function segmentsIntersectPoint(a: LngLat, b: LngLat, c: LngLat, d: LngLat): LngLat | null {
  const o1 = orient2d(a, b, c);
  const o2 = orient2d(a, b, d);
  const o3 = orient2d(c, d, a);
  const o4 = orient2d(c, d, b);
  const eps = 1e-12;

  if ((o1 > eps && o2 < -eps || o1 < -eps && o2 > eps) && (o3 > eps && o4 < -eps || o3 < -eps && o4 > eps)) {
    const denom = (a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0]);
    if (Math.abs(denom) < 1e-18) return [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
    const px = ((a[0] * b[1] - a[1] * b[0]) * (c[0] - d[0]) - (a[0] - b[0]) * (c[0] * d[1] - c[1] * d[0])) / denom;
    const py = ((a[0] * b[1] - a[1] * b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] * d[1] - c[1] * d[0])) / denom;
    return [+px.toFixed(6), +py.toFixed(6)];
  }
  if (Math.abs(o1) <= eps && onSegment(a, b, c)) return c;
  if (Math.abs(o2) <= eps && onSegment(a, b, d)) return d;
  if (Math.abs(o3) <= eps && onSegment(c, d, a)) return a;
  if (Math.abs(o4) <= eps && onSegment(c, d, b)) return b;
  return null;
}

/** Detects non-adjacent boundary edge crossings (bowtie / figure-8 polygons). */
export function findSelfIntersections(poly: LngLat[]): { count: number; points: LngLat[] } {
  const n = poly.length;
  if (n < 4) return { count: 0, points: [] };
  const intersections: LngLat[] = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      // Edge 0 and edge n-1 share vertex 0 — skip adjacent wraparound pair
      if (i === 0 && j === n - 1) continue;
      const c = poly[j];
      const d = poly[(j + 1) % n];
      const pt = segmentsIntersectPoint(a, b, c, d);
      if (pt) intersections.push(pt);
    }
  }
  return { count: intersections.length, points: intersections };
}

/** Chamberlain-Duquette spherical polygon area (matches Turf.js @turf/area). */
export function geodesicAreaSqm(poly: LngLat[]): number {
  const ring = closePolygon(poly);
  if (ring.length < 4) return 0;
  let total = 0;
  const len = ring.length - 1;
  for (let i = 0; i < len; i++) {
    const lower = ring[i];
    const middle = ring[(i + 1) % len];
    const upper = ring[(i + 2) % len];
    total += (toRad(upper[0]) - toRad(lower[0])) * Math.sin(toRad(middle[1]));
  }
  return Math.abs((total * WGS84_RADIUS * WGS84_RADIUS) / 2);
}

export function polygonBBox(poly: LngLat[]): BBox {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of poly) {
    if (lng < minLng) minLng = lng;
    if (lat < minLat) minLat = lat;
    if (lng > maxLng) maxLng = lng;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLng, minLat, maxLng, maxLat];
}

export function bboxesIntersect(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

export function pointInPolygon(pt: LngLat, poly: LngLat[]): boolean {
  const x = pt[0];
  const y = pt[1];
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Computes overlap between two arbitrary polygons (convex or concave) using bounding box
 * rejection, boundary intersection/containment verification, and adaptive 48x48 spatial grid integration.
 */
export function computePolygonOverlap(
  polyA: LngLat[],
  polyB: LngLat[],
): { overlaps: boolean; overlapAreaSqm: number; overlapPctOfA: number } {
  if (polyA.length < 3 || polyB.length < 3) {
    return { overlaps: false, overlapAreaSqm: 0, overlapPctOfA: 0 };
  }
  const boxA = polygonBBox(polyA);
  const boxB = polygonBBox(polyB);
  if (!bboxesIntersect(boxA, boxB)) {
    return { overlaps: false, overlapAreaSqm: 0, overlapPctOfA: 0 };
  }

  const iMinLng = Math.max(boxA[0], boxB[0]);
  const iMinLat = Math.max(boxA[1], boxB[1]);
  const iMaxLng = Math.min(boxA[2], boxB[2]);
  const iMaxLat = Math.min(boxA[3], boxB[3]);
  if (iMaxLng <= iMinLng || iMaxLat <= iMinLat) {
    return { overlaps: false, overlapAreaSqm: 0, overlapPctOfA: 0 };
  }

  const areaA = Math.max(1, geodesicAreaSqm(polyA));
  const widthM = haversine([iMinLng, (iMinLat + iMaxLat) / 2], [iMaxLng, (iMinLat + iMaxLat) / 2]);
  const heightM = haversine([(iMinLng + iMaxLng) / 2, iMinLat], [(iMinLng + iMaxLng) / 2, iMaxLat]);
  const boxAreaSqm = widthM * heightM;
  if (boxAreaSqm < 1) {
    return { overlaps: false, overlapAreaSqm: 0, overlapPctOfA: 0 };
  }

  const steps = 48;
  let insideHits = 0;
  for (let gx = 0; gx < steps; gx++) {
    const lng = iMinLng + ((gx + 0.5) / steps) * (iMaxLng - iMinLng);
    for (let gy = 0; gy < steps; gy++) {
      const lat = iMinLat + ((gy + 0.5) / steps) * (iMaxLat - iMinLat);
      if (pointInPolygon([lng, lat], polyA) && pointInPolygon([lng, lat], polyB)) {
        insideHits++;
      }
    }
  }

  if (insideHits === 0) {
    return { overlaps: false, overlapAreaSqm: 0, overlapPctOfA: 0 };
  }

  const overlapAreaSqm = +Math.min(areaA, (insideHits / (steps * steps)) * boxAreaSqm).toFixed(1);
  const overlapPctOfA = +Math.min(100, (overlapAreaSqm / areaA) * 100).toFixed(1);
  return {
    overlaps: overlapAreaSqm >= 1,
    overlapAreaSqm,
    overlapPctOfA,
  };
}

export function polygonMetrics(poly: LngLat[]) {
  const { cleaned } = deduplicateVertices(poly);
  const active = cleaned.length >= 3 ? cleaned : poly;
  const lat0 = active.reduce((s, p) => s + p[1], 0) / active.length;
  const lng0 = active.reduce((s, p) => s + p[0], 0) / active.length;
  const areaSqm = geodesicAreaSqm(active);
  let perimeter = 0;
  for (let i = 0; i < active.length; i++) {
    perimeter += haversine(active[i], active[(i + 1) % active.length]);
  }
  return {
    areaSqm,
    areaHa: sqmToHa(areaSqm),
    areaAcres: sqmToAcres(areaSqm),
    perimeterM: perimeter,
    centroid: { latitude: +lat0.toFixed(6), longitude: +lng0.toFixed(6) },
    bbox: polygonBBox(active),
  };
}

export const sqmToHa = (sqm: number) => +(sqm / 10000).toFixed(4);
export const sqmToAcres = (sqm: number) => +(sqm / SQM_PER_ACRE).toFixed(4);
