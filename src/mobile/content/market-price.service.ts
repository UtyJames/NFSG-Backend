import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as dns from 'node:dns';
import * as https from 'node:https';

export type MarketCategory = 'Grains' | 'Tubers' | 'Legumes' | 'Cash Crops' | 'Produce';

export interface MarketLocationQuote {
  market: string;
  state: string | null;
  priceNgn: number;
  unit: string;
  changePct: number | null;
}

export interface LiveCommodityPrice {
  id: string;
  commodity: string;
  displayName: string;
  variant: string | null;
  category: MarketCategory;
  scope: 'NIGERIA' | 'GLOBAL';
  market: string;
  state: string | null;
  unit: string;
  priceType: string | null;
  priceNgn: number;
  minPriceNgn: number | null;
  maxPriceNgn: number | null;
  marketCount: number;
  markets: MarketLocationQuote[];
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
  displayName: string;
  variant: string;
  category: MarketCategory;
  market: string;
  /** Factor converting Yahoo Finance quoted unit into USD per 100 kg. */
  toUsdPer100Kg: (rawQuote: number) => number;
}

// Contract multipliers converting Yahoo Finance futures quotes -> USD per 100 kg
const GLOBAL_BENCHMARKS: FuturesSpec[] = [
  {
    symbol: 'CC=F',
    commodity: 'Cocoa',
    displayName: 'Cocoa Beans',
    variant: 'Export Grade (ICE)',
    category: 'Cash Crops',
    market: 'Global Export Benchmark',
    toUsdPer100Kg: (p) => p / 10,
  },
  {
    symbol: 'ZW=F',
    commodity: 'Wheat',
    displayName: 'Milling Wheat',
    variant: 'Global Benchmark (CBOT)',
    category: 'Grains',
    market: 'Global Export Benchmark',
    toUsdPer100Kg: (p) => (p / 100) * 3.67437,
  },
  {
    symbol: 'ZS=F',
    commodity: 'Soybean',
    displayName: 'Soybeans',
    variant: 'Global Benchmark (CBOT)',
    category: 'Legumes',
    market: 'Global Export Benchmark',
    toUsdPer100Kg: (p) => (p / 100) * 3.67437,
  },
  {
    symbol: 'CT=F',
    commodity: 'Cotton',
    displayName: 'Cotton Lint',
    variant: 'Export Grade (ICE)',
    category: 'Cash Crops',
    market: 'Global Export Benchmark',
    toUsdPer100Kg: (p) => (p / 100) * 220.462,
  },
  {
    symbol: 'ZC=F',
    commodity: 'Maize',
    displayName: 'Maize (Export Benchmark)',
    variant: 'Global Benchmark (CBOT)',
    category: 'Grains',
    market: 'Global Export Benchmark',
    toUsdPer100Kg: (p) => (p / 100) * 3.93683,
  },
  {
    symbol: 'ZR=F',
    commodity: 'Rice',
    displayName: 'Rough Rice (Export Benchmark)',
    variant: 'Global Benchmark (CBOT)',
    category: 'Grains',
    market: 'Global Export Benchmark',
    toUsdPer100Kg: (p) => p * 2.20462,
  },
];

interface CanonicalMeta {
  canonical: string;
  displayName: string;
  variant: string | null;
  category: MarketCategory;
}

const EXACT_COMMODITY_MAP: Record<string, CanonicalMeta> = {
  'rice (local)': { canonical: 'Rice', displayName: 'Local Rice', variant: 'Local Rice', category: 'Grains' },
  'rice (imported)': { canonical: 'Rice', displayName: 'Imported Rice', variant: 'Imported Rice', category: 'Grains' },
  'rice (milled, local)': { canonical: 'Rice', displayName: 'Local Rice', variant: 'Local Rice', category: 'Grains' },
  rice: { canonical: 'Rice', displayName: 'Local Rice', variant: 'Local Rice', category: 'Grains' },

  'maize (yellow)': { canonical: 'Maize', displayName: 'Yellow Maize', variant: 'Yellow Maize', category: 'Grains' },
  'maize (white)': { canonical: 'Maize', displayName: 'White Maize', variant: 'White Maize', category: 'Grains' },
  'maize flour': { canonical: 'Maize', displayName: 'Maize Flour', variant: 'Maize Flour', category: 'Grains' },
  maize: { canonical: 'Maize', displayName: 'Yellow Maize', variant: 'Yellow Maize', category: 'Grains' },
  corn: { canonical: 'Maize', displayName: 'Yellow Maize', variant: 'Yellow Maize', category: 'Grains' },

  wheat: { canonical: 'Wheat', displayName: 'Wheat', variant: null, category: 'Grains' },

  'sorghum (brown)': { canonical: 'Sorghum', displayName: 'Brown Sorghum', variant: 'Brown Sorghum', category: 'Grains' },
  'sorghum (white)': { canonical: 'Sorghum', displayName: 'White Sorghum', variant: 'White Sorghum', category: 'Grains' },
  sorghum: { canonical: 'Sorghum', displayName: 'Sorghum', variant: null, category: 'Grains' },

  millet: { canonical: 'Millet', displayName: 'Millet', variant: null, category: 'Grains' },

  'cassava meal (gari, yellow)': { canonical: 'Cassava', displayName: 'Yellow Garri', variant: 'Yellow Garri', category: 'Tubers' },
  'cassava meal (gari, white)': { canonical: 'Cassava', displayName: 'White Garri', variant: 'White Garri', category: 'Tubers' },
  'gari (white)': { canonical: 'Cassava', displayName: 'White Garri', variant: 'White Garri', category: 'Tubers' },
  'gari (yellow)': { canonical: 'Cassava', displayName: 'Yellow Garri', variant: 'Yellow Garri', category: 'Tubers' },
  'garri (white)': { canonical: 'Cassava', displayName: 'White Garri', variant: 'White Garri', category: 'Tubers' },
  'garri (yellow)': { canonical: 'Cassava', displayName: 'Yellow Garri', variant: 'Yellow Garri', category: 'Tubers' },
  garri: { canonical: 'Cassava', displayName: 'White Garri', variant: 'White Garri', category: 'Tubers' },
  gari: { canonical: 'Cassava', displayName: 'White Garri', variant: 'White Garri', category: 'Tubers' },
  cassava: { canonical: 'Cassava', displayName: 'Cassava Tuber', variant: null, category: 'Tubers' },

  yam: { canonical: 'Yam', displayName: 'Yam', variant: null, category: 'Tubers' },
  yams: { canonical: 'Yam', displayName: 'Yam', variant: null, category: 'Tubers' },
  'sweet potato': { canonical: 'Sweet Potato', displayName: 'Sweet Potato', variant: null, category: 'Tubers' },
  'sweet potatoes': { canonical: 'Sweet Potato', displayName: 'Sweet Potato', variant: null, category: 'Tubers' },
  'irish potato': { canonical: 'Irish Potato', displayName: 'Irish Potato', variant: null, category: 'Tubers' },
  'potatoes (irish)': { canonical: 'Irish Potato', displayName: 'Irish Potato', variant: null, category: 'Tubers' },
  potatoes: { canonical: 'Irish Potato', displayName: 'Irish Potato', variant: null, category: 'Tubers' },

  soybean: { canonical: 'Soybean', displayName: 'Soybeans', variant: null, category: 'Legumes' },
  soybeans: { canonical: 'Soybean', displayName: 'Soybeans', variant: null, category: 'Legumes' },

  'cowpea (beans)': { canonical: 'Cowpea (Beans)', displayName: 'Brown Beans', variant: 'Brown Beans', category: 'Legumes' },
  cowpeas: { canonical: 'Cowpea (Beans)', displayName: 'Brown Beans', variant: 'Brown Beans', category: 'Legumes' },
  'cowpeas (brown)': { canonical: 'Cowpea (Beans)', displayName: 'Brown Beans', variant: 'Brown Beans', category: 'Legumes' },
  'cowpeas (white)': { canonical: 'Cowpea (Beans)', displayName: 'White Beans', variant: 'White Beans', category: 'Legumes' },
  'beans (red)': { canonical: 'Cowpea (Beans)', displayName: 'Brown Beans', variant: 'Brown Beans', category: 'Legumes' },
  'beans (white)': { canonical: 'Cowpea (Beans)', displayName: 'White Beans', variant: 'White Beans', category: 'Legumes' },
  'beans (niebe)': { canonical: 'Cowpea (Beans)', displayName: 'White Beans', variant: 'White Beans', category: 'Legumes' },
  beans: { canonical: 'Cowpea (Beans)', displayName: 'Brown Beans', variant: 'Brown Beans', category: 'Legumes' },

  'groundnuts (shelled)': { canonical: 'Groundnut', displayName: 'Groundnut', variant: 'Shelled', category: 'Legumes' },
  groundnuts: { canonical: 'Groundnut', displayName: 'Groundnut', variant: null, category: 'Legumes' },
  groundnut: { canonical: 'Groundnut', displayName: 'Groundnut', variant: null, category: 'Legumes' },
  egusi: { canonical: 'Egusi (Melon)', displayName: 'Egusi (Melon Seed)', variant: null, category: 'Legumes' },
  'egusi (melon)': { canonical: 'Egusi (Melon)', displayName: 'Egusi (Melon Seed)', variant: null, category: 'Legumes' },

  'sesame (beniseed)': { canonical: 'Sesame (Beniseed)', displayName: 'Sesame (Beniseed)', variant: null, category: 'Cash Crops' },
  sesame: { canonical: 'Sesame (Beniseed)', displayName: 'Sesame (Beniseed)', variant: null, category: 'Cash Crops' },
  beniseed: { canonical: 'Sesame (Beniseed)', displayName: 'Sesame (Beniseed)', variant: null, category: 'Cash Crops' },

  cocoa: { canonical: 'Cocoa', displayName: 'Cocoa Beans', variant: null, category: 'Cash Crops' },
  'cocoa beans': { canonical: 'Cocoa', displayName: 'Cocoa Beans', variant: null, category: 'Cash Crops' },
  'oil palm': { canonical: 'Oil Palm', displayName: 'Palm Oil', variant: 'Palm Oil', category: 'Cash Crops' },
  'oil (palm)': { canonical: 'Oil Palm', displayName: 'Palm Oil', variant: 'Palm Oil', category: 'Cash Crops' },
  'palm oil': { canonical: 'Oil Palm', displayName: 'Palm Oil', variant: 'Palm Oil', category: 'Cash Crops' },
  cashew: { canonical: 'Cashew', displayName: 'Raw Cashew Nuts', variant: null, category: 'Cash Crops' },
  'cashew nuts': { canonical: 'Cashew', displayName: 'Raw Cashew Nuts', variant: null, category: 'Cash Crops' },
  cotton: { canonical: 'Cotton', displayName: 'Cotton Lint', variant: null, category: 'Cash Crops' },
  hibiscus: { canonical: 'Hibiscus (Zobo)', displayName: 'Hibiscus (Zobo)', variant: null, category: 'Cash Crops' },
  zobo: { canonical: 'Hibiscus (Zobo)', displayName: 'Hibiscus (Zobo)', variant: null, category: 'Cash Crops' },

  ginger: { canonical: 'Ginger', displayName: 'Ginger', variant: null, category: 'Produce' },
  tomatoes: { canonical: 'Tomatoes', displayName: 'Tomatoes', variant: null, category: 'Produce' },
  tomato: { canonical: 'Tomatoes', displayName: 'Tomatoes', variant: null, category: 'Produce' },
  onions: { canonical: 'Onions', displayName: 'Red Onions', variant: null, category: 'Produce' },
  onion: { canonical: 'Onions', displayName: 'Red Onions', variant: null, category: 'Produce' },
  pepper: { canonical: 'Pepper', displayName: 'Fresh Pepper', variant: null, category: 'Produce' },
  'chili pepper': { canonical: 'Pepper', displayName: 'Fresh Pepper', variant: null, category: 'Produce' },
  plantain: { canonical: 'Plantain', displayName: 'Plantain', variant: null, category: 'Produce' },
  plantains: { canonical: 'Plantain', displayName: 'Plantain', variant: null, category: 'Produce' },
  okra: { canonical: 'Okra', displayName: 'Okra', variant: null, category: 'Produce' },
  'poultry (chicken)': { canonical: 'Poultry (Chicken)', displayName: 'Broiler Chicken', variant: null, category: 'Produce' },
  poultry: { canonical: 'Poultry (Chicken)', displayName: 'Broiler Chicken', variant: null, category: 'Produce' },
  chicken: { canonical: 'Poultry (Chicken)', displayName: 'Broiler Chicken', variant: null, category: 'Produce' },
  eggs: { canonical: 'Poultry (Chicken)', displayName: 'Poultry Eggs', variant: 'Crate (30)', category: 'Produce' },
  'fish / catfish': { canonical: 'Fish / Catfish', displayName: 'Live Catfish', variant: null, category: 'Produce' },
  catfish: { canonical: 'Fish / Catfish', displayName: 'Live Catfish', variant: null, category: 'Produce' },
  fish: { canonical: 'Fish / Catfish', displayName: 'Smoked / Fresh Fish', variant: null, category: 'Produce' },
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
  'bread',
  'pasta',
  'noodles',
  'soap',
  'charcoal',
  'firewood',
  'gas',
  'water',
];

/** Maps external market feed crop labels (WFP/HAPI/AFEX/futures) to canonical NFSG commodity metadata. */
export function canonicalizeCommodity(raw: string): CanonicalMeta | null {
  const clean = (raw || '').trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (NON_FARM_EXCLUSIONS.some((ex) => lower.includes(ex))) return null;
  if (EXACT_COMMODITY_MAP[lower]) return EXACT_COMMODITY_MAP[lower];

  for (const [alias, mapped] of Object.entries(EXACT_COMMODITY_MAP)) {
    if (lower.startsWith(`${alias} (`) || lower === `${alias}s` || lower.includes(alias)) {
      return mapped;
    }
  }
  return { canonical: clean, displayName: clean, variant: null, category: 'Produce' };
}

/** Checks whether a farmer's crop matches a market price entry across aliases. */
export function commoditiesMatch(a: string, b: string): boolean {
  const ca = canonicalizeCommodity(a)?.canonical || a.trim();
  const cb = canonicalizeCommodity(b)?.canonical || b.trim();
  return ca.toLowerCase() === cb.toLowerCase();
}

/**
 * Normalizes messy WFP/retail weight & volume units (e.g. "1.25 KG", "2.5 KG", "500 G", "100 KG", "750 ML")
 * into consistent, directly comparable units ("per 1 kg" or "per 1 litre") so duplicates across
 * pack sizes merge cleanly instead of creating confusing scattered rows.
 */
export function normalizePriceUnit(rawUnit: string, rawPrice: number): { unit: string; priceNgn: number } {
  const u = (rawUnit || '').trim().toUpperCase();
  if (!u || u === 'KG' || u === '1 KG' || u === '1KG') {
    return { unit: '1 kg', priceNgn: rawPrice };
  }

  // Match "<number> KG" (e.g., "1.25 KG", "2.5 KG", "50 KG", "100 KG")
  const kgMatch = u.match(/^(\d+(?:\.\d+)?)\s*KG$/);
  if (kgMatch) {
    const kg = parseFloat(kgMatch[1]);
    if (isFinite(kg) && kg > 0) {
      // Keep 50 kg / 100 kg bags normalized to per 1 kg so retail & wholesale can be compared cleanly
      return { unit: '1 kg', priceNgn: rawPrice / kg };
    }
  }

  // Match "<number> G" (grams)
  const gMatch = u.match(/^(\d+(?:\.\d+)?)\s*G$/);
  if (gMatch) {
    const g = parseFloat(gMatch[1]);
    if (isFinite(g) && g > 0) {
      return { unit: '1 kg', priceNgn: (rawPrice / g) * 1000 };
    }
  }

  // Match litres / ml
  if (u === 'L' || u === '1 L' || u === '1L' || u === 'LITRE' || u === 'LITER') {
    return { unit: '1 litre', priceNgn: rawPrice };
  }
  const lMatch = u.match(/^(\d+(?:\.\d+)?)\s*L$/);
  if (lMatch) {
    const l = parseFloat(lMatch[1]);
    if (isFinite(l) && l > 0) {
      return { unit: '1 litre', priceNgn: rawPrice / l };
    }
  }
  const mlMatch = u.match(/^(\d+(?:\.\d+)?)\s*ML$/);
  if (mlMatch) {
    const ml = parseFloat(mlMatch[1]);
    if (isFinite(ml) && ml > 0) {
      return { unit: '1 litre', priceNgn: (rawPrice / ml) * 1000 };
    }
  }

  // Clean fallback labels
  if (u === 'UNIT' || u === 'PIECE' || u === 'PCS') return { unit: '1 unit', priceNgn: rawPrice };
  if (u === 'TUBER' || u === 'TUBERS') return { unit: '1 tuber', priceNgn: rawPrice };
  return { unit: rawUnit.trim().toLowerCase(), priceNgn: rawPrice };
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
    unit: '100 kg bag',
  };
}

const NIGERIA_REFERENCE_SPECS: Array<{
  id: string;
  commodity: string;
  displayName: string;
  variant: string | null;
  category: MarketCategory;
  unit: string;
  changePct: number;
  markets: Array<{ market: string; state: string; priceNgn: number }>;
}> = [
  {
    id: 'ref-cocoa-ng',
    commodity: 'Cocoa',
    displayName: 'Cocoa Beans',
    variant: 'Dried Export Grade',
    category: 'Cash Crops',
    unit: '1 kg',
    changePct: 2.1,
    markets: [
      { market: 'Ondo Town Cocoa Market', state: 'Ondo', priceNgn: 11200 },
      { market: 'Ikom Cocoa Hub', state: 'Cross River', priceNgn: 10900 },
      { market: 'Ile-Ife Produce Market', state: 'Osun', priceNgn: 11050 },
    ],
  },
  {
    id: 'ref-white-garri',
    commodity: 'Cassava',
    displayName: 'White Garri',
    variant: 'White Garri',
    category: 'Tubers',
    unit: '1 kg',
    changePct: 1.4,
    markets: [
      { market: 'Bodija Market', state: 'Oyo', priceNgn: 920 },
      { market: 'Mile 12 Market', state: 'Lagos', priceNgn: 1050 },
      { market: 'Kuto Market', state: 'Ogun', priceNgn: 890 },
      { market: 'Wuse Market', state: 'FCT (Abuja)', priceNgn: 1020 },
    ],
  },
  {
    id: 'ref-yellow-garri',
    commodity: 'Cassava',
    displayName: 'Yellow Garri',
    variant: 'Yellow Garri',
    category: 'Tubers',
    unit: '1 kg',
    changePct: 1.8,
    markets: [
      { market: 'New Benin Market', state: 'Edo', priceNgn: 980 },
      { market: 'Mile 12 Market', state: 'Lagos', priceNgn: 1120 },
      { market: 'Onitsha Main Market', state: 'Anambra', priceNgn: 1010 },
      { market: 'Port Harcourt Mile 1', state: 'Rivers', priceNgn: 1100 },
    ],
  },
  {
    id: 'ref-red-onions',
    commodity: 'Onions',
    displayName: 'Red Onions',
    variant: 'Dry Bulb',
    category: 'Produce',
    unit: '1 kg',
    changePct: -1.6,
    markets: [
      { market: 'Dawanau Market', state: 'Kano', priceNgn: 1150 },
      { market: 'Illela Onion Market', state: 'Sokoto', priceNgn: 1080 },
      { market: 'Mile 12 Market', state: 'Lagos', priceNgn: 1550 },
      { market: 'Dei-Dei Market', state: 'FCT (Abuja)', priceNgn: 1380 },
    ],
  },
  {
    id: 'ref-tomatoes',
    commodity: 'Tomatoes',
    displayName: 'Tomatoes',
    variant: 'Fresh Basket Grade',
    category: 'Produce',
    unit: '1 kg',
    changePct: -2.4,
    markets: [
      { market: 'Yankaba Market', state: 'Kano', priceNgn: 1100 },
      { market: 'Jos Terminus', state: 'Plateau', priceNgn: 1180 },
      { market: 'Mile 12 Market', state: 'Lagos', priceNgn: 1650 },
      { market: 'Mararaba Market', state: 'Nasarawa', priceNgn: 1350 },
    ],
  },
  {
    id: 'ref-pepper',
    commodity: 'Pepper',
    displayName: 'Fresh Pepper',
    variant: 'Ata Rodo / Tatashe',
    category: 'Produce',
    unit: '1 kg',
    changePct: 1.2,
    markets: [
      { market: 'Kaduna Central Market', state: 'Kaduna', priceNgn: 1850 },
      { market: 'Mile 12 Market', state: 'Lagos', priceNgn: 2400 },
      { market: 'Sasha Market', state: 'Oyo', priceNgn: 2150 },
    ],
  },
  {
    id: 'ref-plantain',
    commodity: 'Plantain',
    displayName: 'Plantain',
    variant: 'Mature Bunch',
    category: 'Produce',
    unit: '1 bunch',
    changePct: 0.9,
    markets: [
      { market: 'Oja Oba Market', state: 'Ondo', priceNgn: 4800 },
      { market: 'Oyingbo Market', state: 'Lagos', priceNgn: 6200 },
      { market: 'Uyo Itam Market', state: 'Akwa Ibom', priceNgn: 5100 },
    ],
  },
  {
    id: 'ref-palm-oil',
    commodity: 'Oil Palm',
    displayName: 'Palm Oil',
    variant: 'Unrefined Red Oil',
    category: 'Cash Crops',
    unit: '1 litre',
    changePct: 1.5,
    markets: [
      { market: 'New Benin Market', state: 'Edo', priceNgn: 1850 },
      { market: 'Umuahia Main Market', state: 'Abia', priceNgn: 1780 },
      { market: 'Mile 12 Market', state: 'Lagos', priceNgn: 2150 },
      { market: 'Wuse Market', state: 'FCT (Abuja)', priceNgn: 2100 },
    ],
  },
  {
    id: 'ref-yam',
    commodity: 'Yam',
    displayName: 'Yam',
    variant: 'White Puna Tuber',
    category: 'Tubers',
    unit: '1 tuber',
    changePct: 0.6,
    markets: [
      { market: 'Zaki Biam Yam Market', state: 'Benue', priceNgn: 2400 },
      { market: 'Lafia Produce Market', state: 'Nasarawa', priceNgn: 2650 },
      { market: 'Mile 12 Market', state: 'Lagos', priceNgn: 3800 },
      { market: 'Garki Market', state: 'FCT (Abuja)', priceNgn: 3300 },
    ],
  },
  {
    id: 'ref-sesame',
    commodity: 'Sesame (Beniseed)',
    displayName: 'Sesame (Beniseed)',
    variant: 'Cleaned White',
    category: 'Cash Crops',
    unit: '1 kg',
    changePct: 1.9,
    markets: [
      { market: 'Dawanau Market', state: 'Kano', priceNgn: 2450 },
      { market: 'Gumel Produce Market', state: 'Jigawa', priceNgn: 2380 },
      { market: 'Lafia Grain Market', state: 'Nasarawa', priceNgn: 2420 },
    ],
  },
  {
    id: 'ref-ginger',
    commodity: 'Ginger',
    displayName: 'Ginger',
    variant: 'Split Dried',
    category: 'Produce',
    unit: '1 kg',
    changePct: 2.3,
    markets: [
      { market: 'Kafanchan Market', state: 'Kaduna', priceNgn: 3600 },
      { market: 'Kachia Ginger Hub', state: 'Kaduna', priceNgn: 3500 },
      { market: 'Dawanau Market', state: 'Kano', priceNgn: 3850 },
    ],
  },
  {
    id: 'ref-cashew',
    commodity: 'Cashew',
    displayName: 'Raw Cashew Nuts',
    variant: 'Export Grade RCN',
    category: 'Cash Crops',
    unit: '1 kg',
    changePct: 1.7,
    markets: [
      { market: 'Ogbomoso Produce Hub', state: 'Oyo', priceNgn: 1950 },
      { market: 'Anyigba Market', state: 'Kogi', priceNgn: 1850 },
      { market: 'Ilorin Ipata Market', state: 'Kwara', priceNgn: 1900 },
    ],
  },
  {
    id: 'ref-egusi',
    commodity: 'Egusi (Melon)',
    displayName: 'Egusi (Melon Seed)',
    variant: 'Shelled',
    category: 'Legumes',
    unit: '1 kg',
    changePct: 1.1,
    markets: [
      { market: 'Bida Market', state: 'Niger', priceNgn: 3200 },
      { market: 'Lokoja International', state: 'Kogi', priceNgn: 3350 },
      { market: 'Mile 12 Market', state: 'Lagos', priceNgn: 3800 },
    ],
  },
  {
    id: 'ref-irish-potato',
    commodity: 'Irish Potato',
    displayName: 'Irish Potato',
    variant: 'Highland Grade',
    category: 'Tubers',
    unit: '1 kg',
    changePct: -0.8,
    markets: [
      { market: 'Mangu Potato Market', state: 'Plateau', priceNgn: 950 },
      { market: 'Jos Terminus', state: 'Plateau', priceNgn: 1050 },
      { market: 'Wuse Market', state: 'FCT (Abuja)', priceNgn: 1450 },
    ],
  },
  {
    id: 'ref-groundnut',
    commodity: 'Groundnut',
    displayName: 'Groundnut',
    variant: 'Shelled',
    category: 'Legumes',
    unit: '1 kg',
    changePct: 0.7,
    markets: [
      { market: 'Dawanau Market', state: 'Kano', priceNgn: 1650 },
      { market: 'Gombe Main Market', state: 'Gombe', priceNgn: 1580 },
      { market: 'Bodija Market', state: 'Oyo', priceNgn: 1850 },
    ],
  },
  {
    id: 'ref-soybeans',
    commodity: 'Soybean',
    displayName: 'Soybeans',
    variant: 'Cleaned Grain',
    category: 'Legumes',
    unit: '1 kg',
    changePct: 1.3,
    markets: [
      { market: 'Gboko Grain Market', state: 'Benue', priceNgn: 1120 },
      { market: 'Dawanau Market', state: 'Kano', priceNgn: 1180 },
      { market: 'Funtua Market', state: 'Katsina', priceNgn: 1150 },
    ],
  },
  {
    id: 'ref-hibiscus',
    commodity: 'Hibiscus (Zobo)',
    displayName: 'Hibiscus (Zobo)',
    variant: 'Dried Calyces',
    category: 'Cash Crops',
    unit: '1 kg',
    changePct: 0.5,
    markets: [
      { market: 'Dawanau Market', state: 'Kano', priceNgn: 2150 },
      { market: 'Hadejia Market', state: 'Jigawa', priceNgn: 2050 },
      { market: 'Katsina Central', state: 'Katsina', priceNgn: 2100 },
    ],
  },
  {
    id: 'ref-catfish',
    commodity: 'Fish / Catfish',
    displayName: 'Live Catfish',
    variant: 'Table Size',
    category: 'Produce',
    unit: '1 kg',
    changePct: 0.8,
    markets: [
      { market: 'Ikorodu Fish Farm Hub', state: 'Lagos', priceNgn: 3800 },
      { market: 'Moniya Market', state: 'Oyo', priceNgn: 3500 },
      { market: 'Kuje Market', state: 'FCT (Abuja)', priceNgn: 3750 },
    ],
  },
  {
    id: 'ref-eggs',
    commodity: 'Poultry (Chicken)',
    displayName: 'Poultry Eggs',
    variant: 'Crate (30 Eggs)',
    category: 'Produce',
    unit: '1 crate',
    changePct: 1.0,
    markets: [
      { market: 'Abeokuta Poultry Hub', state: 'Ogun', priceNgn: 5200 },
      { market: 'Agege Market', state: 'Lagos', priceNgn: 5600 },
      { market: 'Ibadan Bodija', state: 'Oyo', priceNgn: 5300 },
    ],
  },
];

function buildNigeriaMarketCatalog(): LiveCommodityPrice[] {
  const today = new Date().toISOString();
  return NIGERIA_REFERENCE_SPECS.map((spec) => {
    const prices = spec.markets.map((m) => m.priceNgn);
    const avg = Math.round(prices.reduce((s, p) => s + p, 0) / prices.length);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    return {
      id: spec.id,
      commodity: spec.commodity,
      displayName: spec.displayName,
      variant: spec.variant,
      category: spec.category,
      scope: 'NIGERIA',
      market: `Nigeria Avg (${spec.markets.length} markets)`,
      state: null,
      unit: spec.unit,
      priceType: 'Nigeria Market',
      priceNgn: avg,
      minPriceNgn: min,
      maxPriceNgn: max,
      marketCount: spec.markets.length,
      markets: spec.markets.map((m) => ({
        market: m.market,
        state: m.state,
        priceNgn: m.priceNgn,
        unit: spec.unit,
        changePct: spec.changePct,
      })),
      source: 'NFSG Market Desk',
      observedAt: today,
      previousPriceNgn: Math.round(avg / (1 + spec.changePct / 100)),
      changePct: spec.changePct,
    };
  });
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

    // Deduplicate: never add a confusing CBOT Global Benchmark if we already have real Nigerian market quotes for that crop
    const domesticCommodities = new Set(wfpItems.map((i) => i.commodity.toLowerCase()));
    const filteredGlobal = globalResult.items.filter(
      (g) => !domesticCommodities.has(g.commodity.toLowerCase()),
    );

    // Merge baseline Nigerian Commodity Market Reference ONLY for major crops missing from live feeds (zero duplicates)
    const liveKeys = new Set(
      [...wfpItems, ...filteredGlobal].map(
        (i) => `${i.commodity.toLowerCase()}|${i.displayName.toLowerCase()}`,
      ),
    );
    const liveDisplayNames = new Set(
      [...wfpItems, ...filteredGlobal].map((i) => i.displayName.toLowerCase()),
    );
    const catalogFill = buildNigeriaMarketCatalog().filter(
      (ref) =>
        !liveKeys.has(`${ref.commodity.toLowerCase()}|${ref.displayName.toLowerCase()}`) &&
        !liveDisplayNames.has(ref.displayName.toLowerCase()),
    );

    const items = [...wfpItems, ...filteredGlobal, ...catalogFill];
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
      displayName: string;
      variant: string | null;
      category: MarketCategory;
      unit: string;
      priceType: string;
      marketCode: string;
      marketName: string;
      state: string;
      price: number;
      date: string;
    };

    // Group strictly by (canonical | displayName) so all pack sizes (1.25 KG, 50 KG, KG) merge into ONE clean entry!
    const groups = new Map<string, GroupRow[]>();
    for (const r of rows) {
      if ((r.currency_code || 'NGN').toUpperCase() !== 'NGN') continue;
      const rawPrice = Number(r.price);
      if (!isFinite(rawPrice) || rawPrice <= 0) continue;
      const mapped = canonicalizeCommodity(String(r.commodity_name || ''));
      if (!mapped) continue;

      const priceType = String(r.price_type || 'Retail').trim();
      const date = String(r.reference_period_start || '').slice(0, 10);
      if (!date) continue;

      const normalized = normalizePriceUnit(String(r.unit || 'KG'), rawPrice);
      if (!isFinite(normalized.priceNgn) || normalized.priceNgn <= 0) continue;

      const key = `${mapped.canonical.toLowerCase()}|${mapped.displayName.toLowerCase()}`;
      const list = groups.get(key) ?? [];
      list.push({
        canonical: mapped.canonical,
        displayName: mapped.displayName,
        variant: mapped.variant,
        category: mapped.category,
        unit: normalized.unit,
        priceType,
        marketCode: String(r.market_code || r.market_name || '').trim().toLowerCase(),
        marketName: String(r.market_name || 'Local Market').trim(),
        state: String(r.admin1_name || '').trim(),
        price: normalized.priceNgn,
        date,
      });
      groups.set(key, list);
    }

    const out: LiveCommodityPrice[] = [];
    for (const [key, allRows] of groups) {
      // Pick the dominant normalized unit (e.g. '1 kg') so mixed units never average apples & oranges
      const unitCounts = new Map<string, number>();
      for (const r of allRows) {
        unitCounts.set(r.unit, (unitCounts.get(r.unit) ?? 0) + 1);
      }
      const primaryUnit = [...unitCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || allRows[0].unit;
      let list = allRows.filter((r) => r.unit === primaryUnit);

      // Prefer Retail if available (most intuitive for farmers), otherwise keep whatever priceType exists
      const retailRows = list.filter((r) => r.priceType.toLowerCase() === 'retail');
      if (retailRows.length >= 2) {
        list = retailRows;
      }

      const dates = Array.from(new Set(list.map((x) => x.date))).sort((a, b) => b.localeCompare(a));
      const latestDate = dates[0];
      const prevDate = dates[1] ?? null;
      const latestRaw = list.filter((x) => x.date === latestDate);
      const prevRaw = prevDate ? list.filter((x) => x.date === prevDate) : [];

      // Deduplicate latest rows by marketName|state (averaging multiple entries from the exact same market)
      const byMarket = new Map<string, { marketName: string; state: string; prices: number[]; code: string }>();
      for (const r of latestRaw) {
        const mKey = `${r.marketName.toLowerCase()}|${r.state.toLowerCase()}`;
        const existing = byMarket.get(mKey);
        if (existing) existing.prices.push(r.price);
        else byMarket.set(mKey, { marketName: r.marketName, state: r.state, prices: [r.price], code: r.marketCode });
      }

      const prevByMarket = new Map<string, number[]>();
      for (const r of prevRaw) {
        const mKey = `${r.marketName.toLowerCase()}|${r.state.toLowerCase()}`;
        prevByMarket.set(mKey, [...(prevByMarket.get(mKey) ?? []), r.price]);
      }

      const marketQuotes: MarketLocationQuote[] = [];
      const marketPrices: number[] = [];
      for (const [mKey, info] of byMarket) {
        const avgM = info.prices.reduce((s, p) => s + p, 0) / info.prices.length;
        marketPrices.push(avgM);
        const prevList = prevByMarket.get(mKey);
        const prevM = prevList?.length ? prevList.reduce((s, p) => s + p, 0) / prevList.length : null;
        const mChange = prevM && prevM > 0 ? +(((avgM - prevM) / prevM) * 100).toFixed(1) : null;
        marketQuotes.push({
          market: info.marketName,
          state: info.state || null,
          priceNgn: Math.round(avgM),
          unit: primaryUnit,
          changePct: mChange,
        });
      }

      // Sort breakdown quotes across distinct states first, up to 5 clean markets
      const seenStates = new Set<string>();
      const topMarkets: MarketLocationQuote[] = [];
      for (const q of marketQuotes.sort((a, b) => a.priceNgn - b.priceNgn)) {
        const st = (q.state || q.market).toLowerCase();
        if (!seenStates.has(st)) {
          seenStates.add(st);
          topMarkets.push(q);
        }
        if (topMarkets.length >= 5) break;
      }

      const avgLatest = marketPrices.reduce((s, p) => s + p, 0) / marketPrices.length;
      const minPrice = Math.min(...marketPrices);
      const maxPrice = Math.max(...marketPrices);

      const prevAll = prevRaw.map((x) => x.price);
      const avgPrev = prevAll.length ? prevAll.reduce((s, p) => s + p, 0) / prevAll.length : null;
      const avgChangePct =
        avgPrev && avgPrev > 0 ? +(((avgLatest - avgPrev) / avgPrev) * 100).toFixed(1) : null;

      const sample = latestRaw[0];
      const marketCount = byMarket.size;
      const slug = key.replace(/[^a-z0-9]+/gi, '-').toLowerCase();

      out.push({
        id: `wfp-${slug}`,
        commodity: sample.canonical,
        displayName: sample.displayName,
        variant: sample.variant,
        category: sample.category,
        scope: 'NIGERIA',
        market:
          marketCount === 1
            ? [topMarkets[0]?.market, topMarkets[0]?.state].filter(Boolean).join(', ')
            : `Nigeria Avg (${marketCount} markets)`,
        state: marketCount === 1 ? topMarkets[0]?.state || null : null,
        unit: primaryUnit,
        priceType: 'Nigeria Market',
        priceNgn: Math.round(avgLatest),
        minPriceNgn: marketCount > 1 ? Math.round(minPrice) : null,
        maxPriceNgn: marketCount > 1 ? Math.round(maxPrice) : null,
        marketCount,
        markets: topMarkets,
        source: 'Nigeria Market Monitor',
        observedAt: new Date(`${latestDate}T00:00:00Z`).toISOString(),
        previousPriceNgn: avgPrev ? Math.round(avgPrev) : null,
        changePct: avgChangePct,
      });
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
      GLOBAL_BENCHMARKS.map(async (spec): Promise<LiveCommodityPrice | null> => {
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

        const prevConverted =
          isFinite(prevRaw) && prevRaw > 0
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
          displayName: spec.displayName,
          variant: spec.variant,
          category: spec.category,
          scope: 'GLOBAL',
          market: spec.market,
          state: null,
          unit: converted.unit,
          priceType: 'Export Benchmark',
          priceNgn: converted.priceNgn,
          minPriceNgn: null,
          maxPriceNgn: null,
          marketCount: 1,
          markets: [],
          source: 'Global Export Benchmark',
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
