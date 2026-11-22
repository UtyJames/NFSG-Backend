/**
 * Geodesic helpers for farm boundaries. Polygons are arrays of [lng, lat] (GeoJSON order).
 * Area uses a local equirectangular projection around the centroid, which is accurate
 * to well under 0.5% for farm-sized parcels. Swap for PostGIS ST_Area(geography) once
 * PostGIS is enabled on the database.
 */
const R = 6371008.8; // mean Earth radius (m)
const toRad = (d: number) => (d * Math.PI) / 180;

export type LngLat = [number, number];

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
        Math.abs(p[0]) <= 180 &&
        Math.abs(p[1]) <= 90,
    )
  );
}

export function haversine(a: LngLat, b: LngLat): number {
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function polygonMetrics(poly: LngLat[]) {
  const lat0 = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  const lng0 = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const cos0 = Math.cos(toRad(lat0));
  const pts = poly.map(([lng, lat]) => [toRad(lng - lng0) * R * cos0, toRad(lat - lat0) * R]);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  let perimeter = 0;
  for (let i = 0; i < poly.length; i++) perimeter += haversine(poly[i], poly[(i + 1) % poly.length]);
  return {
    areaSqm: Math.abs(area) / 2,
    perimeterM: perimeter,
    centroid: { latitude: lat0, longitude: lng0 },
  };
}

export const sqmToHa = (sqm: number) => +(sqm / 10000).toFixed(4);
