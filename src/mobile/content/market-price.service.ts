import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as dns from 'node:dns';
import * as https from 'node:https';

export interface LiveCommodityPrice {
  id: string;
  commodity: string;
  variant: string | null;
  market: string;
  state: string | null;
  unit: string;
  priceType: string | null;
  priceNgn: number;
  source: string;
  observedAt: string;
  previousPriceNgn: number | null;
  changePct: number | null;
}

export interface MarketFeedResult {
  items: LiveCommodityPrice[];
  sources: string[];
  fxRateUsdNgn: number | null;
  lastUpdated: string | null;
}

interface FuturesSpec {
  symbol: string;
  commodity: string;
  variant: string;
  market: string;
  /** Factor converting Yahoo Finance quoted unit into USD per 100 kg. */
  toUsdPer100Kg: (rawQuote: number) => number;
}

// Contract multipliers converting Yahoo Finance futures quotes -> USD per 100 kg:
// - CC=F: USD per metric ton (1,000 kg) -> divide by 10
// - ZW=F / ZS=F: US cents per 60 lb bushel -> USD/bu * 36.7437 bu/MT / 10
// - ZC=F: US cents per 56 lb bushel -> USD/bu * 39.3683 bu/MT / 10
// - CT=F: US cents per lb -> USD/lb * 220.462 lb per 100 kg
// - ZR=F: USD per cwt (100 lb) -> USD/cwt * 2.20462 cwt per 100 kg
const GLOBAL_BENCHMARKS: FuturesSpec[] = [
  {
    symbol: 'CC=F',
    commodity: 'Cocoa',
    variant: 'Export Grade Benchmark (ICE)',
    market: 'Global Futures Benchmark',
    toUsdPer100Kg: (p) => p / 10,
  },
  {
    symbol: 'ZW=F',
    commodity: 'Wheat',
    variant: 'Milling Wheat Benchmark (CBOT)',
    market: 'Global Futures Benchmark',
    toUsdPer100Kg: (p) => (p / 100) * 3.67437,
  },
  {
    symbol: 'ZS=F',
    commodity: 'Soybean',
    variant: 'Yellow Soybean Benchmark (CBOT)',
    market: 'Global Futures Benchmark',
    toUsdPer100Kg: (p) => (p / 100) * 3.67437,
  },
  {
    symbol: 'CT=F',
    commodity: 'Cotton',
    variant: 'Cotton Lint Benchmark (ICE)',
    market: 'Global Futures Benchmark',
    toUsdPer100Kg: (p) => (p / 100) * 220.462,
  },
  {
    symbol: 'ZC=F',
    commodity: 'Maize',
    variant: 'Yellow Corn Benchmark (CBOT)',
    market: 'Global Futures Benchmark',
    toUsdPer100Kg: (p) => (p / 100) * 3.93683,
  },
  {
    symbol: 'ZR=F',
    commodity: 'Rice',
    variant: 'Rough Rice Benchmark (CBOT)',
    market: 'Global Futures Benchmark',
    toUsdPer100Kg: (p) => p * 2.20462,
  },
];

const EXACT_COMMODITY_MAP: Record<string, { canonical: string; variant: string | null }> = {
  'rice (local)': { canonical: 'Rice', variant: 'Local Rice' },
  'rice (imported)': { canonical: 'Rice', variant: 'Imported Rice' },
  rice: { canonical: 'Rice', variant: null },
  'maize (yellow)': { canonical: 'Maize', variant: 'Yellow Maize' },
  'maize (white)': { canonical: 'Maize', variant: 'White Maize' },
  'maize flour': { canonical: 'Maize', variant: 'Maize Flour' },
  maize: { canonical: 'Maize', variant: null },
  corn: { canonical: 'Maize', variant: null },
  wheat: { canonical: 'Wheat', variant: null },
  'sorghum (brown)': { canonical: 'Sorghum', variant: 'Brown Sorghum' },
  'sorghum (white)': { canonical: 'Sorghum', variant: 'White Sorghum' },
  sorghum: { canonical: 'Sorghum', variant: null },
  millet: { canonical: 'Millet', variant: null },
  'cassava meal (gari, yellow)': { canonical: 'Cassava', variant: 'Yellow Garri' },
  'cassava meal (gari, white)': { canonical: 'Cassava', variant: 'White Garri' },
  'gari (white)': { canonical: 'Cassava', variant: 'White Garri' },
  'gari (yellow)': { canonical: 'Cassava', variant: 'Yellow Garri' },
  cassava: { canonical: 'Cassava', variant: null },
  yam: { canonical: 'Yam', variant: null },
  yams: { canonical: 'Yam', variant: null },
  'sweet potato': { canonical: 'Sweet Potato', variant: null },
  'sweet potatoes': { canonical: 'Sweet Potato', variant: null },
  soybean: { canonical: 'Soybean', variant: null },
  soybeans: { canonical: 'Soybean', variant: null },
  'cowpea (beans)': { canonical: 'Cowpea (Beans)', variant: null },
  cowpeas: { canonical: 'Cowpea (Beans)', variant: 'Cowpeas' },
  'cowpeas (brown)': { canonical: 'Cowpea (Beans)', variant: 'Brown Cowpeas' },
  'cowpeas (white)': { canonical: 'Cowpea (Beans)', variant: 'White Cowpeas' },
  'beans (red)': { canonical: 'Cowpea (Beans)', variant: 'Red Beans' },
  'beans (white)': { canonical: 'Cowpea (Beans)', variant: 'White Beans' },
  beans: { canonical: 'Cowpea (Beans)', variant: null },
  'groundnuts (shelled)': { canonical: 'Groundnut', variant: 'Shelled Groundnut' },
  groundnuts: { canonical: 'Groundnut', variant: null },
  groundnut: { canonical: 'Groundnut', variant: null },
  'sesame (beniseed)': { canonical: 'Sesame (Beniseed)', variant: null },
  sesame: { canonical: 'Sesame (Beniseed)', variant: null },
  beniseed: { canonical: 'Sesame (Beniseed)', variant: null },
  cocoa: { canonical: 'Cocoa', variant: null },
  'oil palm': { canonical: 'Oil Palm', variant: null },
  'oil (palm)': { canonical: 'Oil Palm', variant: 'Palm Oil' },
  'palm oil': { canonical: 'Oil Palm', variant: 'Palm Oil' },
  cashew: { canonical: 'Cashew', variant: null },
  cotton: { canonical: 'Cotton', variant: null },
  ginger: { canonical: 'Ginger', variant: null },
  tomatoes: { canonical: 'Tomatoes', variant: null },
  tomato: { canonical: 'Tomatoes', variant: null },
  'poultry (chicken)': { canonical: 'Poultry (Chicken)', variant: null },
  poultry: { canonical: 'Poultry (Chicken)', variant: null },
  chicken: { canonical: 'Poultry (Chicken)', variant: null },
  eggs: { canonical: 'Poultry (Chicken)', variant: 'Poultry Eggs' },
  'fish / catfish': { canonical: 'Fish / Catfish', variant: null },
  catfish: { canonical: 'Fish / Catfish', variant: 'Catfish' },
  fish: { canonical: 'Fish / Catfish', variant: 'Market Fish' },
};

const NON_FARM_EXCLUSIONS = [
  'fuel',
  'petrol',
  'diesel',
  'salt',
  'sugar',
  'seasoning',
  'maggi',
  'milk',
  'oil (vegetable)',
];

/** Maps external market feed crop labels (WFP/HAPI/AFEX/futures) to canonical NFSG commodity names. */
export function canonicalizeCommodity(raw: string): { canonical: string; variant: string | null } | null {
  const clean = (raw || '').trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (NON_FARM_EXCLUSIONS.some((ex) => lower.includes(ex))) return null;
  if (EXACT_COMMODITY_MAP[lower]) return EXACT_COMMODITY_MAP[lower];

  for (const [alias, mapped] of Object.entries(EXACT_COMMODITY_MAP)) {
    if (lower.startsWith(`${alias} (`) || lower.includes(alias)) {
      return mapped;
    }
  }
  return { canonical: clean, variant: null };
}

/** Checks whether a farmer's crop matches a market price entry across aliases (e.g. "Oil Palm" ~ "Oil (palm)"). */
export function commoditiesMatch(a: string, b: string): boolean {
  const ca = canonicalizeCommodity(a)?.canonical || a.trim();
  const cb = canonicalizeCommodity(b)?.canonical || b.trim();
  return ca.toLowerCase() === cb.toLowerCase();
}

/** Converts a Yahoo Finance global futures quote to NGN / 100 kg using live USD/NGN FX. */
export function convertFuturesPriceToNgnPer100Kg(
  symbol: string,
  rawPrice: number,
  fxUsdNgn: number,
): { priceNgn: number; unit: string } | null {
  if (!isFinite(rawPrice) || rawPrice <= 0 || !isFinite(fxUsdNgn) || fxUsdNgn <= 0) return null;
  const spec = GLOBAL_BENCHMARKS.find((s) => s.symbol === symbol);
  if (!spec) return null;
  return {
    priceNgn: Math.round(spec.toUsdPer100Kg(rawPrice) * fxUsdNgn),
    unit: '100 kg',
  };
}

const publicDnsResolver = new dns.Resolver();
publicDnsResolver.setServers(['1.1.1.1', '8.8.8.8']);

function ipv4LookupFallback(
  hostname: string,
  _opts: dns.LookupOptions,
  cb: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
) {
  dns.lookup(hostname, { family: 4 }, (err, address, family) => {
    if (!err && address) return cb(null, address, family || 4);
    publicDnsResolver.resolve4(hostname, (err2, addresses) => {
      if (err2 || !addresses?.length) return cb(err || err2, '', 4);
      cb(null, addresses[0], 4);
    });
  });
}

@Injectable()
export class MarketPriceFeedService {
  private readonly logger = new Logger(MarketPriceFeedService.name);
  private readonly ttlMs: number;
  private readonly appIdentifier: string;
  private cache: { at: number; data: MarketFeedResult } | null = null;
  private inflight: Promise<MarketFeedResult> | null = null;

  constructor(config: ConfigService) {
    this.ttlMs = Math.max(5, Number(config.get('MARKET_PRICE_CACHE_MINUTES') || 360)) * 60_000;
    const rawId = config.get<string>('HDX_HAPI_APP_NAME') || 'nfsg-mobile:admin@farmerssupportgroup.com';
    this.appIdentifier = Buffer.from(rawId).toString('base64');
  }

  private async getJson<T = any>(url: string, timeoutMs = 10_000): Promise<T> {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (compatible; NFSG-Mobile/1.0)',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as T;
    } catch (fetchErr) {
      return await new Promise<T>((resolve, reject) => {
        const req = https.request(
          url,
          {
            method: 'GET',
            family: 4,
            lookup: ipv4LookupFallback as NonNullable<https.RequestOptions['lookup']>,
            timeout: timeoutMs,
            headers: {
              Accept: 'application/json',
              'User-Agent': 'Mozilla/5.0 (compatible; NFSG-Mobile/1.0)',
            },
          },
          (res) => {
            let raw = '';
            res.on('data', (chunk) => (raw += chunk));
            res.on('end', () => {
              const status = res.statusCode ?? 0;
              if (status < 200 || status >= 300) {
                return reject(new Error(`HTTP ${status}`));
              }
              try {
                resolve(JSON.parse(raw) as T);
              } catch (parseErr) {
                reject(parseErr);
              }
            });
          },
        );
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', () => reject(fetchErr));
        req.end();
      });
    }
  }

  async getPrices(): Promise<MarketFeedResult> {
    if (this.cache && Date.now() - this.cache.at < this.ttlMs) {
      return this.cache.data;
    }
    if (this.inflight) return this.inflight;

    this.inflight = this.refresh()
      .then((data) => {
        if (data.items.length > 0) {
          this.cache = { at: Date.now(), data };
        }
        return data.items.length > 0 || !this.cache ? data : this.cache.data;
      })
      .catch((err) => {
        this.logger.warn(`Live market price refresh failed: ${(err as Error).message}`);
        return this.cache?.data ?? { items: [], sources: [], fxRateUsdNgn: null, lastUpdated: null };
      })
      .finally(() => {
        this.inflight = null;
      });

    return this.inflight;
  }

  private async refresh(): Promise<MarketFeedResult> {
    const [wfpItems, globalResult] = await Promise.all([
      this.fetchWfpNigeriaPrices().catch((err) => {
        this.logger.warn(`WFP/HDX HAPI fetch error: ${(err as Error).message}`);
        return [] as LiveCommodityPrice[];
      }),
      this.fetchGlobalBenchmarks().catch((err) => {
        this.logger.warn(`Global futures fetch error: ${(err as Error).message}`);
        return { items: [] as LiveCommodityPrice[], fxRateUsdNgn: null as number | null };
      }),
    ]);

    const items = [...wfpItems, ...globalResult.items];
    const sources = Array.from(new Set(items.map((i) => i.source)));
    const dates = items.map((i) => Date.parse(i.observedAt)).filter((t) => !isNaN(t));
    const lastUpdated = dates.length ? new Date(Math.max(...dates)).toISOString() : null;

    return {
      items,
      sources,
      fxRateUsdNgn: globalResult.fxRateUsdNgn,
      lastUpdated,
    };
  }

  private async fetchWfpNigeriaPrices(): Promise<LiveCommodityPrice[]> {
    const start = new Date(Date.now() - 150 * 86_400_000).toISOString().slice(0, 10);
    const url =
      `https://hapi.humdata.org/api/v2/food-security-nutrition-poverty/food-prices-market-monitor` +
      `?location_code=NGA&start_date=${start}&limit=5000&output_format=json&app_identifier=${encodeURIComponent(this.appIdentifier)}`;

    const payload = await this.getJson<{ data?: any[] }>(url, 14_000);
    const rows = Array.isArray(payload?.data) ? payload.data : [];
    if (!rows.length) return [];

    type GroupRow = {
      canonical: string;
      variant: string | null;
      unit: string;
      priceType: string;
      marketCode: string;
      marketName: string;
      state: string;
      price: number;
      date: string;
    };

    const groups = new Map<string, GroupRow[]>();
    for (const r of rows) {
      if ((r.currency_code || 'NGN').toUpperCase() !== 'NGN') continue;
      const price = Number(r.price);
      if (!isFinite(price) || price <= 0) continue;
      const mapped = canonicalizeCommodity(String(r.commodity_name || ''));
      if (!mapped) continue;

      const unit = String(r.unit || 'KG').trim();
      const priceType = String(r.price_type || 'Retail').trim();
      const date = String(r.reference_period_start || '').slice(0, 10);
      if (!date) continue;

      const key = `${mapped.canonical}|${mapped.variant || ''}|${unit}|${priceType}`;
      const list = groups.get(key) ?? [];
      list.push({
        canonical: mapped.canonical,
        variant: mapped.variant,
        unit,
        priceType,
        marketCode: String(r.market_code || r.market_name || ''),
        marketName: String(r.market_name || 'Local Market').trim(),
        state: String(r.admin1_name || '').trim(),
        price,
        date,
      });
      groups.set(key, list);
    }

    const out: LiveCommodityPrice[] = [];
    for (const [key, list] of groups) {
      const dates = Array.from(new Set(list.map((x) => x.date))).sort((a, b) => b.localeCompare(a));
      const latestDate = dates[0];
      const prevDate = dates[1] ?? null;
      const latestRows = list.filter((x) => x.date === latestDate);
      const prevRows = prevDate ? list.filter((x) => x.date === prevDate) : [];

      const avgLatest = +(latestRows.reduce((s, x) => s + x.price, 0) / latestRows.length).toFixed(2);
      const avgPrev = prevRows.length
        ? +(prevRows.reduce((s, x) => s + x.price, 0) / prevRows.length).toFixed(2)
        : null;
      const avgChangePct =
        avgPrev && avgPrev > 0 ? +(((avgLatest - avgPrev) / avgPrev) * 100).toFixed(1) : null;

      const marketCount = new Set(latestRows.map((x) => x.marketCode || x.marketName)).size;
      const sample = latestRows[0];
      const slug = key.replace(/[^a-z0-9]+/gi, '-').toLowerCase();

      out.push({
        id: `wfp-avg-${slug}`,
        commodity: sample.canonical,
        variant: sample.variant,
        market: `Nigeria Avg (${marketCount} market${marketCount === 1 ? '' : 's'})`,
        state: null,
        unit: sample.unit,
        priceType: sample.priceType,
        priceNgn: Math.round(avgLatest),
        source: 'WFP / UN HDX Nigeria',
        observedAt: new Date(`${latestDate}T00:00:00Z`).toISOString(),
        previousPriceNgn: avgPrev ? Math.round(avgPrev) : null,
        changePct: avgChangePct,
      });

      // Up to 2 representative individual markets across distinct states for local visibility
      const seenStates = new Set<string>();
      const picked: GroupRow[] = [];
      for (const r of latestRows) {
        const stKey = r.state.toLowerCase();
        if (!seenStates.has(stKey) || picked.length < 2) {
          if (!picked.some((p) => p.marketCode === r.marketCode)) {
            seenStates.add(stKey);
            picked.push(r);
          }
        }
        if (picked.length >= 2) break;
      }

      for (const m of picked) {
        const prevMarket = prevRows.find((p) => p.marketCode === m.marketCode);
        const mChangePct =
          prevMarket && prevMarket.price > 0
            ? +(((m.price - prevMarket.price) / prevMarket.price) * 100).toFixed(1)
            : null;
        out.push({
          id: `wfp-mkt-${slug}-${m.marketCode.replace(/[^a-z0-9]+/gi, '-')}`,
          commodity: m.canonical,
          variant: m.variant,
          market: m.marketName,
          state: m.state || null,
          unit: m.unit,
          priceType: m.priceType,
          priceNgn: Math.round(m.price),
          source: 'WFP / UN HDX Nigeria',
          observedAt: new Date(`${latestDate}T00:00:00Z`).toISOString(),
          previousPriceNgn: prevMarket ? Math.round(prevMarket.price) : null,
          changePct: mChangePct,
        });
      }
    }

    return out;
  }

  private async fetchGlobalBenchmarks(): Promise<{
    items: LiveCommodityPrice[];
    fxRateUsdNgn: number | null;
  }> {
    const fxJson = await this.getJson<{ rates?: { NGN?: number } }>('https://open.er-api.com/v6/latest/USD', 8000);
    const fx = Number(fxJson?.rates?.NGN);
    if (!isFinite(fx) || fx <= 0) {
      return { items: [], fxRateUsdNgn: null };
    }

    const settled = await Promise.allSettled(
      GLOBAL_BENCHMARKS.map(async (spec) => {
        const res = await this.getJson<{
          chart?: {
            result?: Array<{
              meta?: {
                regularMarketPrice?: number;
                chartPreviousClose?: number;
                regularMarketTime?: number;
              };
            }>;
          };
        }>(
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(spec.symbol)}?interval=1d&range=5d`,
          8000,
        );
        const meta = res?.chart?.result?.[0]?.meta;
        const rawPrice = Number(meta?.regularMarketPrice);
        const prevRaw = Number(meta?.chartPreviousClose);
        const converted = convertFuturesPriceToNgnPer100Kg(spec.symbol, rawPrice, fx);
        if (!converted) return null;

        const prevConverted = isFinite(prevRaw) && prevRaw > 0
          ? convertFuturesPriceToNgnPer100Kg(spec.symbol, prevRaw, fx)
          : null;
        const changePct =
          prevConverted && prevConverted.priceNgn > 0
            ? +(((converted.priceNgn - prevConverted.priceNgn) / prevConverted.priceNgn) * 100).toFixed(1)
            : null;
        const observedAt = meta?.regularMarketTime
          ? new Date(meta.regularMarketTime * 1000).toISOString()
          : new Date().toISOString();

        return {
          id: `global-${spec.symbol.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
          commodity: spec.commodity,
          variant: spec.variant,
          market: spec.market,
          state: null,
          unit: converted.unit,
          priceType: 'Global Benchmark',
          priceNgn: converted.priceNgn,
          source: 'ICE/CBOT Global Benchmark',
          observedAt,
          previousPriceNgn: prevConverted?.priceNgn ?? null,
          changePct,
        } satisfies LiveCommodityPrice;
      }),
    );

    const items = settled
      .filter((r): r is PromiseFulfilledResult<LiveCommodityPrice | null> => r.status === 'fulfilled')
      .map((r) => r.value)
      .filter((x): x is LiveCommodityPrice => x !== null);

    return { items, fxRateUsdNgn: +fx.toFixed(2) };
  }
}
