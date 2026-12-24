import { BadGatewayException, BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthedMobileAccount } from '../common/mobile-auth.guard';
import { parseFarmSizeHa } from '../common/phone.util';
import {
  canonicalizeCommodity,
  commoditiesMatch,
  LiveCommodityPrice,
  MarketPriceFeedService,
} from './market-price.service';

// WMO weather interpretation codes → label + icon key used by the app
const WMO: Record<number, [string, string]> = {
  0: ['Clear sky', 'sunny'], 1: ['Mainly clear', 'partly-sunny'], 2: ['Partly cloudy', 'partly-sunny'], 3: ['Overcast', 'cloudy'],
  45: ['Fog', 'fog'], 48: ['Rime fog', 'fog'],
  51: ['Light drizzle', 'rainy'], 53: ['Drizzle', 'rainy'], 55: ['Heavy drizzle', 'rainy'],
  61: ['Light rain', 'rainy'], 63: ['Rain', 'rainy'], 65: ['Heavy rain', 'rainy'],
  66: ['Freezing rain', 'rainy'], 67: ['Freezing rain', 'rainy'],
  80: ['Rain showers', 'rainy'], 81: ['Rain showers', 'rainy'], 82: ['Violent showers', 'thunderstorm'],
  95: ['Thunderstorm', 'thunderstorm'], 96: ['Thunderstorm with hail', 'thunderstorm'], 99: ['Thunderstorm with hail', 'thunderstorm'],
};
const describe = (code: number) => WMO[code] ?? ['Unknown', 'cloudy'];

@Injectable()
export class WeatherService {
  private readonly logger = new Logger(WeatherService.name);
  private cache = new Map<string, { at: number; data: any }>();
  private geoCache = new Map<string, { at: number; lat: number; lng: number; resolvedName: string }>();
  private readonly ttlMs: number;
  private readonly baseUrl: string;

  constructor(config: ConfigService) {
    this.ttlMs = Number(config.get('WEATHER_CACHE_MINUTES') || 20) * 60_000;
    // Open-Meteo needs no key for non-commercial use; set WEATHER_BASE_URL to the customer endpoint for commercial plans.
    this.baseUrl = config.get('WEATHER_BASE_URL') || 'https://api.open-meteo.com/v1/forecast';
  }

  /** Resolve exact Nigerian LGA coordinates via Open-Meteo Geocoding API (cached 24h) with fallback. */
  async forecastForPlace(lga?: string, state?: string, fallbackLat?: number, fallbackLng?: number) {
    const cleanLga = (lga || '').trim();
    const cleanState = (state || '').trim();
    const cacheKey = `${cleanLga.toLowerCase()}|${cleanState.toLowerCase()}`;

    let lat = fallbackLat;
    let lng = fallbackLng;
    let resolvedLabel = [cleanLga, cleanState].filter(Boolean).join(', ') || 'Nigeria';

    const cachedGeo = cacheKey !== '|' ? this.geoCache.get(cacheKey) : undefined;
    if (cachedGeo && Date.now() - cachedGeo.at < 24 * 3600_000) {
      lat = cachedGeo.lat;
      lng = cachedGeo.lng;
      resolvedLabel = cachedGeo.resolvedName;
    } else if (cleanLga) {
      const queries = [
        `${cleanLga}`,
        cleanState ? `${cleanLga} ${cleanState}` : '',
      ].filter(Boolean);

      for (const q of queries) {
        try {
          const qs = new URLSearchParams({
            name: q,
            count: '8',
            language: 'en',
            format: 'json',
            countryCode: 'NG',
          });
          const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${qs}`, {
            headers: { Accept: 'application/json', 'User-Agent': 'NFSG-Platform/1.0' },
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) continue;
          const json: any = await res.json();
          const results: any[] = Array.isArray(json?.results) ? json.results : [];
          if (!results.length) continue;

          const stateLower = cleanState.toLowerCase().replace(/\s*state$/i, '');
          const best =
            (stateLower
              ? results.find((r) =>
                  String(r.admin1 || '')
                    .toLowerCase()
                    .includes(stateLower),
                )
              : null) || results[0];

          if (best && isFinite(Number(best.latitude)) && isFinite(Number(best.longitude))) {
            lat = Number(best.latitude);
            lng = Number(best.longitude);
            resolvedLabel = [cleanLga, cleanState || best.admin1].filter(Boolean).join(', ');
            this.geoCache.set(cacheKey, { at: Date.now(), lat, lng, resolvedName: resolvedLabel });
            break;
          }
        } catch (err) {
          this.logger.warn(`LGA geocoding failed for "${q}": ${(err as Error).message}`);
        }
      }
    }

    if (lat == null || lng == null || !isFinite(lat) || !isFinite(lng)) {
      throw new BadRequestException('Provide a valid LGA/State or latitude/longitude');
    }

    const forecast = await this.forecast(lat, lng);
    return {
      ...forecast,
      placeLabel: resolvedLabel,
    };
  }

  async forecast(lat: number, lng: number) {
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new BadRequestException('Valid latitude and longitude are required');
    }
    // ~1.1 km grid — farms in the same area share one upstream call.
    const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return { ...hit.data, cached: true };

    const params = new URLSearchParams({
      latitude: lat.toFixed(4),
      longitude: lng.toFixed(4),
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m,is_day',
      hourly: 'temperature_2m,precipitation_probability,weather_code',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum',
      timezone: 'Africa/Lagos',
      forecast_days: '10',
      wind_speed_unit: 'kmh',
    });
    let raw: any;
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`${this.baseUrl}?${params}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'NFSG-Platform/1.0' },
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        raw = await res.json();
        if (raw?.current) break;
        throw new Error('Incomplete weather payload');
      } catch (err) {
        lastErr = err as Error;
        this.logger.warn(`Weather provider attempt ${attempt + 1} error: ${lastErr.message}`);
      }
    }
    if (!raw?.current) {
      if (hit) return { ...hit.data, cached: true, stale: true };
      throw new BadGatewayException('Weather information is temporarily unavailable');
    }

    const c = raw.current;
    const nowIdx = Math.max(0, (raw.hourly?.time ?? []).findIndex((t: string) => t >= c.time.slice(0, 13)));
    const data = {
      provider: 'open-meteo',
      location: { latitude: raw.latitude, longitude: raw.longitude, elevation: raw.elevation },
      timezone: raw.timezone,
      observedAt: c.time,
      fetchedAt: new Date().toISOString(),
      units: { temperature: '°C', windSpeed: 'km/h', precipitation: 'mm', probability: '%' },
      current: {
        temperature: c.temperature_2m,
        feelsLike: c.apparent_temperature,
        humidity: c.relative_humidity_2m,
        precipitation: c.precipitation,
        windSpeed: c.wind_speed_10m,
        windDirection: c.wind_direction_10m,
        isDay: !!c.is_day,
        code: c.weather_code,
        condition: describe(c.weather_code)[0],
        icon: describe(c.weather_code)[1],
        rainProbability: raw.hourly?.precipitation_probability?.[nowIdx] ?? null,
      },
      hourly: (raw.hourly?.time ?? []).slice(nowIdx, nowIdx + 12).map((t: string, i: number) => ({
        time: t,
        temperature: raw.hourly.temperature_2m[nowIdx + i],
        rainProbability: raw.hourly.precipitation_probability[nowIdx + i],
        code: raw.hourly.weather_code[nowIdx + i],
        icon: describe(raw.hourly.weather_code[nowIdx + i])[1],
      })),
      daily: (raw.daily?.time ?? []).map((d: string, i: number) => ({
        date: d,
        max: raw.daily.temperature_2m_max[i],
        min: raw.daily.temperature_2m_min[i],
        rainProbability: raw.daily.precipitation_probability_max[i],
        precipitation: raw.daily.precipitation_sum[i],
        code: raw.daily.weather_code[i],
        condition: describe(raw.daily.weather_code[i])[0],
        icon: describe(raw.daily.weather_code[i])[1],
      })),
    };
    this.cache.set(key, { at: Date.now(), data });
    if (this.cache.size > 5000) this.cache.delete(this.cache.keys().next().value as string);
    return { ...data, cached: false };
  }
}

@Injectable()
export class ContentService {
  constructor(
    private prisma: PrismaService,
    private marketFeed?: MarketPriceFeedService,
  ) {}

  async news(page = 1, limit = 20, account?: AuthedMobileAccount) {
    const isAdmin = account?.role === 'STAFF' || account?.role === 'SUPER_ADMIN';
    const roleFilter =
      account?.role && !isAdmin
        ? {
            OR: [
              { targetRoles: { has: account.role } },
              { targetRoles: { has: 'ALL' } },
              ...(account.role === 'FARMER' ? [{ targetRoles: { isEmpty: true } }] : []),
            ],
          }
        : {};
    const where: any = { isPublished: true, ...roleFilter };
    const [total, items] = await Promise.all([
      this.prisma.announcement.count({ where }),
      this.prisma.announcement.findMany({
        where,
        orderBy: { publishedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          title: true,
          summary: true,
          category: true,
          imageUrl: true,
          sourceName: true,
          sourceLogoUrl: true,
          targetRoles: true,
          publishedAt: true,
        },
      }),
    ]);
    return { items, total, page, limit, hasMore: page * limit < total };
  }

  async article(id: string) {
    const a = await this.prisma.announcement.findFirst({ where: { id, isPublished: true } });
    if (!a) throw new NotFoundException('Article not found');
    return a;
  }

  /**
   * Commodity market prices combining admin-published records and free live feeds
   * (WFP / UN HDX Nigeria + ICE/CBOT global benchmarks), personalized to the farmer's crop & state.
   */
  async marketPrices(account?: AuthedMobileAccount, commodity?: string, mineOnly = false) {
    const f = account?.farmer;
    const farmRows = f
      ? await this.prisma.farm.findMany({
          where: { farmerId: f.id },
          select: { commodity: true },
          take: 25,
        })
      : [];
    const farmerCommodities = Array.from(
      new Set(
        [f?.commodity, ...farmRows.map((x) => x.commodity)]
          .map((c) => (c || '').trim())
          .filter(Boolean),
      ),
    );
    const farmerState = f?.state?.trim() || null;

    const [dbRows, feed] = await Promise.all([
      this.prisma.commodityPrice.findMany({
        orderBy: { observedAt: 'desc' },
        take: 500,
      }),
      this.marketFeed
        ? this.marketFeed.getPrices()
        : Promise.resolve({ items: [] as LiveCommodityPrice[], sources: [], fxRateUsdNgn: null, lastUpdated: null }),
    ]);

    const groups = new Map<string, typeof dbRows>();
    for (const r of dbRows) {
      const canon = canonicalizeCommodity(r.commodity);
      const cname = canon?.canonical || r.commodity.trim();
      const k = `${cname.toLowerCase()}|${r.market.trim().toLowerCase()}|${r.unit.trim().toLowerCase()}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    const adminItems = [...groups.values()].map(([latest, previous]) => {
      const canon = canonicalizeCommodity(latest.commodity);
      return {
        id: latest.id,
        commodity: canon?.canonical || latest.commodity.trim(),
        displayName: canon?.displayName || latest.commodity.trim(),
        variant: canon?.variant ?? null,
        category: canon?.category || ('Produce' as const),
        scope: 'NIGERIA' as const,
        market: latest.market,
        state: latest.state,
        unit: latest.unit,
        priceType: 'Verified Market' as string | null,
        priceNgn: Math.round(latest.priceNgn),
        minPriceNgn: null as number | null,
        maxPriceNgn: null as number | null,
        marketCount: 1,
        markets: [
          {
            market: latest.market,
            state: latest.state,
            priceNgn: Math.round(latest.priceNgn),
            unit: latest.unit,
            changePct:
              previous && previous.priceNgn > 0
                ? +(((latest.priceNgn - previous.priceNgn) / previous.priceNgn) * 100).toFixed(1)
                : null,
          },
        ],
        source: latest.source || 'NFSG Verified',
        observedAt: latest.observedAt.toISOString(),
        previousPriceNgn: previous ? Math.round(previous.priceNgn) : null,
        changePct:
          previous && previous.priceNgn > 0
            ? +(((latest.priceNgn - previous.priceNgn) / previous.priceNgn) * 100).toFixed(1)
            : null,
        _tier: 0,
      };
    });

    const feedItems = feed.items.map((item) => ({
      ...item,
      _tier: item.scope === 'GLOBAL' ? 2 : 1,
    }));

    // Strict deduplication by (commodity | displayName) prioritizing Admin > Nigeria Local > Global Benchmark
    const dedupMap = new Map<string, (typeof adminItems)[number] | (typeof feedItems)[number]>();
    for (const raw of [...adminItems, ...feedItems]) {
      const dedupKey = `${raw.commodity.trim().toLowerCase()}|${(raw.displayName || raw.commodity).trim().toLowerCase()}`;
      const existing = dedupMap.get(dedupKey);
      if (!existing) {
        dedupMap.set(dedupKey, raw);
      } else if (raw._tier < existing._tier) {
        // Higher priority source replaces lower priority source, preserving local markets breakdown if helpful
        dedupMap.set(dedupKey, raw);
      } else if (raw._tier === 0 && existing._tier === 0 && raw.market !== existing.market) {
        // Merge multiple admin markets for the same commodity into its markets[] array instead of duplicating cards
        const mergedMarkets = [...(existing.markets || []), ...(raw.markets || [])];
        const prices = mergedMarkets.map((m) => m.priceNgn);
        dedupMap.set(dedupKey, {
          ...existing,
          market: `Nigeria Avg (${mergedMarkets.length} markets)`,
          priceNgn: Math.round(prices.reduce((s, p) => s + p, 0) / prices.length),
          minPriceNgn: Math.min(...prices),
          maxPriceNgn: Math.max(...prices),
          marketCount: mergedMarkets.length,
          markets: mergedMarkets.slice(0, 6),
        });
      }
    }

    const combined = [...dedupMap.values()].map((item) => ({
      ...item,
      matchesFarmer: farmerCommodities.some((fc) => commoditiesMatch(fc, item.commodity)),
    }));

    const availableCommodities = Array.from(new Set(combined.map((i) => i.commodity))).sort((a, b) =>
      a.localeCompare(b),
    );
    const availableCategories = Array.from(new Set(combined.map((i) => i.category)));
    const hasFarmerCropMatch = combined.some((i) => i.matchesFarmer);

    let filtered = combined;
    if (commodity?.trim()) {
      filtered = combined.filter((i) => commoditiesMatch(commodity, i.commodity));
    } else if (mineOnly && farmerCommodities.length && hasFarmerCropMatch) {
      filtered = combined.filter((i) => i.matchesFarmer);
    }

    const stateLower = farmerState?.toLowerCase();
    filtered.sort((a, b) => {
      if (a.matchesFarmer !== b.matchesFarmer) return a.matchesFarmer ? -1 : 1;
      const aStateHit =
        !!stateLower &&
        (a.state?.toLowerCase() === stateLower ||
          (a.markets || []).some((m) => m.state?.toLowerCase() === stateLower));
      const bStateHit =
        !!stateLower &&
        (b.state?.toLowerCase() === stateLower ||
          (b.markets || []).some((m) => m.state?.toLowerCase() === stateLower));
      if (aStateHit !== bStateHit) return aStateHit ? -1 : 1;
      if (a._tier !== b._tier) return a._tier - b._tier;
      return a.displayName.localeCompare(b.displayName);
    });

    const items = filtered.map(({ _tier, ...rest }) => rest);
    const sources = Array.from(new Set(items.map((i) => i.source)));
    const dates = items.map((i) => Date.parse(i.observedAt)).filter((t) => !isNaN(t));
    const lastUpdated = dates.length ? new Date(Math.max(...dates)).toISOString() : feed.lastUpdated;

    return {
      items,
      farmerCommodities,
      farmerState,
      hasFarmerCropMatch,
      availableCommodities,
      availableCategories,
      sources,
      fxRateUsdNgn: feed.fxRateUsdNgn,
      lastUpdated,
    };
  }

  /** Indicative matching against farm size, commodity and state. Never a guarantee of approval. */
  async opportunities(account: AuthedMobileAccount) {
    const startOfToday = new Date();
    startOfToday.setUTCHours(0, 0, 0, 0);
    const isAdmin = account.role === 'STAFF' || account.role === 'SUPER_ADMIN';
    const roleFilter = !isAdmin
      ? {
          OR: [
            { targetRoles: { has: account.role } },
            { targetRoles: { has: 'ALL' } },
            ...(account.role === 'FARMER' ? [{ targetRoles: { isEmpty: true } }] : []),
          ],
        }
      : {};
    const list = await this.prisma.opportunity.findMany({
      where: {
        AND: [
          {
            status: 'PUBLISHED',
            isActive: true,
            OR: [{ deadline: null }, { deadline: { gte: startOfToday } }],
          },
          roleFilter,
        ],
      },
      orderBy: [{ publishedAt: 'desc' }, { deadline: 'asc' }, { createdAt: 'desc' }],
      take: 100,
    });
    const f = account.farmer;
    let sizeHa: number | null = null;
    if (f) {
      const agg = await this.prisma.farm.aggregate({ where: { farmerId: f.id }, _sum: { verifiedAreaHa: true, measuredAreaHa: true } });
      sizeHa = agg._sum.verifiedAreaHa || agg._sum.measuredAreaHa || parseFarmSizeHa(f.farmSize);
    }
    const norm = (s: string) => s.trim().toLowerCase();
    return {
      disclaimer: 'Eligibility shown is indicative only and does not guarantee approval. Final decisions rest with each provider.',
      items: list.map((o) => {
        const e = (o.eligibility as any) || {};
        const reasons: string[] = [];
        const misses: string[] = [];
        if (f && Array.isArray(e.commodities) && e.commodities.length) {
          (e.commodities.map(norm).includes(norm(f.commodity)) ? reasons : misses).push(`Crop: ${f.commodity}`);
        }
        if (f && Array.isArray(e.states) && e.states.length) {
          (e.states.map(norm).includes(norm(f.state)) ? reasons : misses).push(`Location: ${f.state}`);
        }
        if (sizeHa != null && (e.minFarmSizeHa != null || e.maxFarmSizeHa != null)) {
          const ok = (e.minFarmSizeHa == null || sizeHa >= e.minFarmSizeHa) && (e.maxFarmSizeHa == null || sizeHa <= e.maxFarmSizeHa);
          (ok ? reasons : misses).push(`Farm size: ${sizeHa} ha`);
        }
        const match = !f ? 'UNKNOWN' : misses.length ? 'UNLIKELY' : reasons.length ? 'LIKELY' : 'POSSIBLE';
        return { ...o, match, matchReasons: reasons, matchGaps: misses };
      }),
    };
  }

  async opportunity(id: string, account: AuthedMobileAccount) {
    const o = await this.prisma.opportunity.findFirst({
      where: { id, status: 'PUBLISHED', isActive: true },
    });
    if (!o) throw new NotFoundException('Opportunity not found');
    const f = account.farmer;
    let sizeHa: number | null = null;
    if (f) {
      const agg = await this.prisma.farm.aggregate({ where: { farmerId: f.id }, _sum: { verifiedAreaHa: true, measuredAreaHa: true } });
      sizeHa = agg._sum.verifiedAreaHa || agg._sum.measuredAreaHa || parseFarmSizeHa(f.farmSize);
    }
    const norm = (s: string) => s.trim().toLowerCase();
    const e = (o.eligibility as any) || {};
    const reasons: string[] = [];
    const misses: string[] = [];
    if (f && Array.isArray(e.commodities) && e.commodities.length) {
      (e.commodities.map(norm).includes(norm(f.commodity)) ? reasons : misses).push(`Crop: ${f.commodity}`);
    }
    if (f && Array.isArray(e.states) && e.states.length) {
      (e.states.map(norm).includes(norm(f.state)) ? reasons : misses).push(`Location: ${f.state}`);
    }
    if (sizeHa != null && (e.minFarmSizeHa != null || e.maxFarmSizeHa != null)) {
      const ok = (e.minFarmSizeHa == null || sizeHa >= e.minFarmSizeHa) && (e.maxFarmSizeHa == null || sizeHa <= e.maxFarmSizeHa);
      (ok ? reasons : misses).push(`Farm size: ${sizeHa} ha`);
    }
    const match = !f ? 'UNKNOWN' : misses.length ? 'UNLIKELY' : reasons.length ? 'LIKELY' : 'POSSIBLE';
    return {
      ...o,
      match,
      matchReasons: reasons,
      matchGaps: misses,
      disclaimer: 'Eligibility shown is indicative only and does not guarantee approval. Final decisions rest with each provider.',
    };
  }

  async notifications(account: AuthedMobileAccount) {
    const [items, unread] = await Promise.all([
      this.prisma.mobileNotification.findMany({ where: { accountId: account.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.prisma.mobileNotification.count({ where: { accountId: account.id, readAt: null } }),
    ]);
    return { items, unread };
  }

  async markRead(account: AuthedMobileAccount, id?: string) {
    await this.prisma.mobileNotification.updateMany({
      where: { accountId: account.id, readAt: null, ...(id ? { id } : {}) },
      data: { readAt: new Date() },
    });
    return { success: true };
  }
}
