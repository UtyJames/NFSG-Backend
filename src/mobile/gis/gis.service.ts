import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthedMobileAccount, ieq } from '../common/mobile-auth.guard';
import {
  closePolygon,
  computePolygonOverlap,
  deduplicateVertices,
  findSelfIntersections,
  haversine,
  isValidPolygon,
  LngLat,
  polygonMetrics,
} from '../common/geo.util';

export interface ValidatePolygonInput {
  polygon: LngLat[];
  farmId?: string;
  state?: string;
  lga?: string;
}

export interface ElevationProfileInput {
  polygon?: LngLat[];
  points?: LngLat[];
}

interface CachedElevation {
  expiresAt: number;
  payload: ElevationProfileResponse;
}

export interface ElevationSample {
  index: number;
  distanceM: number;
  latitude: number;
  longitude: number;
  elevationM: number;
}

export interface ElevationProfileResponse {
  available: boolean;
  reason?: string;
  source: string;
  disclaimer: string;
  samples: ElevationSample[];
  minElevationM: number | null;
  maxElevationM: number | null;
  meanElevationM: number | null;
  elevationRangeM: number | null;
  elevationGainM: number | null;
  meanSlopeDeg: number | null;
  maxSlopeDeg: number | null;
  maxSlopePct: number | null;
  terrainClass: 'FLAT' | 'GENTLE' | 'ROLLING' | 'STEEP' | 'UNKNOWN';
}

const ELEVATION_SOURCE = 'Copernicus GLO-90 DEM via Open-Meteo (90m resolution)';
const ELEVATION_DISCLAIMER =
  'Indicative terrain elevation (~90m grid). Not survey-grade leveling; distinct from 3D map camera tilt.';

@Injectable()
export class MobileGisService {
  private postgisAvailable: boolean | null = null;
  private elevationCache = new Map<string, CachedElevation>();

  constructor(private prisma: PrismaService) {}

  private async hasPostGis(): Promise<boolean> {
    if (this.postgisAvailable !== null) return this.postgisAvailable;
    try {
      const rows = await this.prisma.$queryRaw<{ installed: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS installed
      `;
      this.postgisAvailable = Boolean(rows?.[0]?.installed);
    } catch {
      this.postgisAvailable = false;
    }
    return this.postgisAvailable;
  }

  private async postGisOverlapAreaSqm(polyA: LngLat[], polyB: LngLat[]): Promise<number | null> {
    try {
      const toWkt = (pts: LngLat[]) => {
        const closed = closePolygon(pts);
        return `SRID=4326;POLYGON((${closed.map(([lng, lat]) => `${lng} ${lat}`).join(',')}))`;
      };
      const wktA = toWkt(polyA);
      const wktB = toWkt(polyB);
      const rows = await this.prisma.$queryRaw<{ area_sqm: number | null }[]>`
        SELECT ST_Area(
          ST_Intersection(
            ST_MakeValid(ST_GeomFromEWKT(${wktA})),
            ST_MakeValid(ST_GeomFromEWKT(${wktB}))
          )::geography
        ) AS area_sqm
      `;
      const val = rows?.[0]?.area_sqm;
      return typeof val === 'number' && Number.isFinite(val) ? +val.toFixed(1) : null;
    } catch {
      return null;
    }
  }

  async validatePolygon(account: AuthedMobileAccount, input: ValidatePolygonInput) {
    if (!input || !Array.isArray(input.polygon)) {
      throw new BadRequestException('polygon coordinate array is required');
    }

    const errors: string[] = [];
    const warnings: string[] = [];
    const spatialEngine: 'POSTGIS' | 'GEODESIC_TS' = (await this.hasPostGis()) ? 'POSTGIS' : 'GEODESIC_TS';

    if (!isValidPolygon(input.polygon)) {
      errors.push('Boundary must contain at least 3 valid [longitude, latitude] points.');
      return {
        valid: false,
        spatialEngine,
        cleanedPolygon: [],
        closedRing: [],
        metrics: {
          areaSqm: 0,
          areaHa: 0,
          areaAcres: 0,
          perimeterM: 0,
          centroid: null,
          vertexCount: 0,
          duplicatesRemoved: 0,
        },
        selfIntersections: 0,
        overlaps: [],
        errors,
        warnings,
      };
    }

    const { cleaned, removedCount } = deduplicateVertices(input.polygon, 0.5);
    if (removedCount > 0) {
      warnings.push(`Cleaned ${removedCount} duplicate or near-zero-spacing point(s).`);
    }

    if (cleaned.length < 3) {
      errors.push('At least 3 distinct corner points are required after removing duplicate points.');
      return {
        valid: false,
        spatialEngine,
        cleanedPolygon: cleaned,
        closedRing: closePolygon(cleaned),
        metrics: {
          areaSqm: 0,
          areaHa: 0,
          areaAcres: 0,
          perimeterM: 0,
          centroid: null,
          vertexCount: cleaned.length,
          duplicatesRemoved: removedCount,
        },
        selfIntersections: 0,
        overlaps: [],
        errors,
        warnings,
      };
    }

    const selfInt = findSelfIntersections(cleaned);
    if (selfInt.count > 0) {
      errors.push('Farm boundary crosses itself. Undo or drag crossing corners to fix.');
    }

    const m = polygonMetrics(cleaned);
    if (m.areaSqm < 10) {
      errors.push('Measured area is too small (minimum 10 m²). Walk the full perimeter.');
    } else if (m.areaSqm > 100_000 * 10_000) {
      errors.push('Measured area exceeds realistic parcel bounds.');
    }

    // Check neighboring mapped farms for overlaps (non-blocking review alert)
    const overlaps: {
      farmId: string;
      farmName: string;
      farmerName: string;
      status: string;
      overlapAreaSqm: number;
      overlapPct: number;
    }[] = [];

    if (errors.length === 0) {
      const stateScope = input.state?.trim() || account.farmer?.state || account.wardAgent?.state || account.lgaCoordinator?.state;
      const lgaScope =
        input.lga?.trim() ||
        account.farmer?.lga ||
        account.wardAgent?.lgaJurisdiction ||
        account.lgaCoordinator?.lgaJurisdiction;

      const latDelta = 0.06; // ~6.6 km search box fallback if LGA missing
      const lngDelta = 0.06;

      const neighbors = await this.prisma.farm.findMany({
        where: {
          id: input.farmId ? { not: input.farmId } : undefined,
          measurements: { some: {} },
          ...(stateScope && lgaScope
            ? { state: ieq(stateScope), lga: ieq(lgaScope) }
            : {
                latitude: { gte: m.centroid.latitude - latDelta, lte: m.centroid.latitude + latDelta },
                longitude: { gte: m.centroid.longitude - lngDelta, lte: m.centroid.longitude + lngDelta },
              }),
        },
        select: {
          id: true,
          name: true,
          status: true,
          farmer: { select: { fullName: true } },
          measurements: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { polygon: true },
          },
        },
        take: 250,
      });

      for (const n of neighbors) {
        const poly = n.measurements?.[0]?.polygon;
        if (!isValidPolygon(poly)) continue;
        let overlapAreaSqm = 0;
        let overlapPct = 0;

        if (spatialEngine === 'POSTGIS') {
          const pgArea = await this.postGisOverlapAreaSqm(cleaned, poly);
          if (pgArea != null && pgArea >= 5) {
            overlapAreaSqm = pgArea;
            overlapPct = +Math.min(100, (pgArea / Math.max(1, m.areaSqm)) * 100).toFixed(1);
          }
        } else {
          const res = computePolygonOverlap(cleaned, poly);
          if (res.overlaps && res.overlapAreaSqm >= 5) {
            overlapAreaSqm = res.overlapAreaSqm;
            overlapPct = res.overlapPctOfA;
          }
        }

        if (overlapAreaSqm >= 5) {
          overlaps.push({
            farmId: n.id,
            farmName: n.name,
            farmerName: n.farmer.fullName,
            status: n.status,
            overlapAreaSqm,
            overlapPct,
          });
        }
      }

      if (overlaps.length > 0) {
        overlaps.sort((a, b) => b.overlapAreaSqm - a.overlapAreaSqm);
        warnings.push(
          `Detected boundary overlap with ${overlaps.length} neighboring farm(s) (${overlaps[0].farmName}). Verify corners before final submission.`,
        );
      }
    }

    return {
      valid: errors.length === 0,
      spatialEngine,
      cleanedPolygon: cleaned,
      closedRing: closePolygon(cleaned),
      metrics: {
        areaSqm: +m.areaSqm.toFixed(1),
        areaHa: m.areaHa,
        areaAcres: m.areaAcres,
        perimeterM: +m.perimeterM.toFixed(1),
        centroid: m.centroid,
        vertexCount: cleaned.length,
        duplicatesRemoved: removedCount,
      },
      selfIntersections: selfInt.count,
      overlaps,
      errors,
      warnings,
    };
  }

  private sampleCoordinates(input: ElevationProfileInput): { coords: LngLat[]; distancesM: number[] } {
    const raw = input.polygon?.length ? input.polygon : input.points ?? [];
    const valid = raw.filter(
      (p) =>
        Array.isArray(p) &&
        p.length >= 2 &&
        typeof p[0] === 'number' &&
        typeof p[1] === 'number' &&
        Math.abs(p[0]) <= 180 &&
        Math.abs(p[1]) <= 90,
    );
    if (valid.length === 0) return { coords: [], distancesM: [] };

    const seq = input.polygon && valid.length >= 3 ? closePolygon(valid) : valid;
    const maxSamples = 36;
    const step = Math.max(1, Math.floor(seq.length / maxSamples));
    const sampled: LngLat[] = [];
    for (let i = 0; i < seq.length; i += step) {
      sampled.push(seq[i]);
    }
    const last = seq[seq.length - 1];
    if (sampled[sampled.length - 1][0] !== last[0] || sampled[sampled.length - 1][1] !== last[1]) {
      sampled.push(last);
    }

    const distancesM: number[] = [0];
    let total = 0;
    for (let i = 1; i < sampled.length; i++) {
      total += haversine(sampled[i - 1], sampled[i]);
      distancesM.push(+total.toFixed(1));
    }
    return { coords: sampled.slice(0, 40), distancesM: distancesM.slice(0, 40) };
  }

  async getElevationProfile(input: ElevationProfileInput): Promise<ElevationProfileResponse> {
    const { coords, distancesM } = this.sampleCoordinates(input);
    if (coords.length === 0) {
      return {
        available: false,
        reason: 'Provide at least 1 valid coordinate or farm boundary.',
        source: ELEVATION_SOURCE,
        disclaimer: ELEVATION_DISCLAIMER,
        samples: [],
        minElevationM: null,
        maxElevationM: null,
        meanElevationM: null,
        elevationRangeM: null,
        elevationGainM: null,
        meanSlopeDeg: null,
        maxSlopeDeg: null,
        maxSlopePct: null,
        terrainClass: 'UNKNOWN',
      };
    }

    const cacheKey = coords.map(([lng, lat]) => `${lat.toFixed(4)},${lng.toFixed(4)}`).join('|');
    const cached = this.elevationCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }

    const lats = coords.map((c) => c[1].toFixed(5)).join(',');
    const lngs = coords.map((c) => c[0].toFixed(5)).join(',');
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${encodeURIComponent(lats)}&longitude=${encodeURIComponent(lngs)}`;

    let elevations: number[] = [];
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(7500) });
      if (!resp.ok) {
        throw new Error(`Open-Meteo HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as { elevation?: unknown };
      if (!Array.isArray(data?.elevation) || data.elevation.length === 0) {
        throw new Error('Empty elevation response');
      }
      elevations = data.elevation.map((e) => (typeof e === 'number' && Number.isFinite(e) ? e : 0));
    } catch (err) {
      return {
        available: false,
        reason: `Terrain elevation lookup offline or unavailable (${err instanceof Error ? err.message : 'network error'}).`,
        source: ELEVATION_SOURCE,
        disclaimer: ELEVATION_DISCLAIMER,
        samples: [],
        minElevationM: null,
        maxElevationM: null,
        meanElevationM: null,
        elevationRangeM: null,
        elevationGainM: null,
        meanSlopeDeg: null,
        maxSlopeDeg: null,
        maxSlopePct: null,
        terrainClass: 'UNKNOWN',
      };
    }

    const samples: ElevationSample[] = coords.map(([longitude, latitude], index) => ({
      index,
      distanceM: distancesM[index] ?? 0,
      latitude: +latitude.toFixed(6),
      longitude: +longitude.toFixed(6),
      elevationM: +Number(elevations[index] ?? elevations[elevations.length - 1] ?? 0).toFixed(1),
    }));

    const vals = samples.map((s) => s.elevationM);
    const minElevationM = +Math.min(...vals).toFixed(1);
    const maxElevationM = +Math.max(...vals).toFixed(1);
    const meanElevationM = +(vals.reduce((s, v) => s + v, 0) / vals.length).toFixed(1);
    const elevationRangeM = +(maxElevationM - minElevationM).toFixed(1);

    let gain = 0;
    const slopeDegs: number[] = [];
    const slopePcts: number[] = [];
    for (let i = 1; i < samples.length; i++) {
      const dz = samples[i].elevationM - samples[i - 1].elevationM;
      if (dz > 0) gain += dz;
      const dx = samples[i].distanceM - samples[i - 1].distanceM;
      if (dx >= 5) {
        const pct = (Math.abs(dz) / dx) * 100;
        const deg = (Math.atan(Math.abs(dz) / dx) * 180) / Math.PI;
        slopePcts.push(pct);
        slopeDegs.push(deg);
      }
    }

    const meanSlopeDeg = slopeDegs.length
      ? +(slopeDegs.reduce((s, v) => s + v, 0) / slopeDegs.length).toFixed(1)
      : 0;
    const maxSlopeDeg = slopeDegs.length ? +Math.max(...slopeDegs).toFixed(1) : 0;
    const maxSlopePct = slopePcts.length ? +Math.max(...slopePcts).toFixed(1) : 0;

    let terrainClass: ElevationProfileResponse['terrainClass'] = 'FLAT';
    if (maxSlopePct >= 16) terrainClass = 'STEEP';
    else if (maxSlopePct >= 8) terrainClass = 'ROLLING';
    else if (maxSlopePct >= 3) terrainClass = 'GENTLE';

    const payload: ElevationProfileResponse = {
      available: true,
      source: ELEVATION_SOURCE,
      disclaimer: ELEVATION_DISCLAIMER,
      samples,
      minElevationM,
      maxElevationM,
      meanElevationM,
      elevationRangeM,
      elevationGainM: +gain.toFixed(1),
      meanSlopeDeg,
      maxSlopeDeg,
      maxSlopePct,
      terrainClass,
    };

    if (this.elevationCache.size >= 300) {
      const oldestKey = this.elevationCache.keys().next().value;
      if (oldestKey) this.elevationCache.delete(oldestKey);
    }
    this.elevationCache.set(cacheKey, {
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      payload,
    });

    return payload;
  }
}
