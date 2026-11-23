import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import 'reflect-metadata';

const require = createRequire(import.meta.url);
const {
  canonicalizeCommodity,
  commoditiesMatch,
  convertFuturesPriceToNgnPer100Kg,
} = require('../dist/mobile/content/market-price.service.js');
const { ContentService } = require('../dist/mobile/content/content.service.js');

test('canonicalizeCommodity maps WFP Nigeria names and NFSG aliases cleanly', () => {
  assert.deepEqual(canonicalizeCommodity('Oil (palm)'), { canonical: 'Oil Palm', variant: 'Palm Oil' });
  assert.deepEqual(canonicalizeCommodity('Rice (local)'), { canonical: 'Rice', variant: 'Local Rice' });
  assert.deepEqual(canonicalizeCommodity('Beans (red)'), { canonical: 'Cowpea (Beans)', variant: 'Red Beans' });
  assert.deepEqual(canonicalizeCommodity('Cowpeas'), { canonical: 'Cowpea (Beans)', variant: 'Cowpeas' });
  assert.deepEqual(canonicalizeCommodity('Groundnuts'), { canonical: 'Groundnut', variant: null });
  assert.deepEqual(canonicalizeCommodity('Fish'), { canonical: 'Fish / Catfish', variant: 'Market Fish' });
  assert.equal(canonicalizeCommodity('Fuel (petrol-gasoline)'), null);
  assert.equal(canonicalizeCommodity('Seasoning (maggi cube)'), null);
});

test('commoditiesMatch matches farmer crop against domestic and global labels', () => {
  assert.equal(commoditiesMatch('Oil Palm', 'Oil (palm)'), true);
  assert.equal(commoditiesMatch('Cowpea (Beans)', 'Beans (white)'), true);
  assert.equal(commoditiesMatch('Fish / Catfish', 'Fish'), true);
  assert.equal(commoditiesMatch('Cocoa', 'Cocoa'), true);
  assert.equal(commoditiesMatch('Rice', 'Maize'), false);
});

test('convertFuturesPriceToNgnPer100Kg converts ICE/CBOT contracts accurately to NGN/100 kg', () => {
  const fx = 1400;
  // Cocoa CC=F: $5000/MT = $500 / 100kg = 700,000 NGN / 100kg
  assert.deepEqual(convertFuturesPriceToNgnPer100Kg('CC=F', 5000, fx), {
    priceNgn: 700000,
    unit: '100 kg',
  });
  // Wheat ZW=F: 600 USX/bu = $6/bu * 3.67437 bu/100kg * 1400 = 30,865 NGN / 100kg
  const wheat = convertFuturesPriceToNgnPer100Kg('ZW=F', 600, fx);
  assert.equal(wheat.unit, '100 kg');
  assert.ok(wheat.priceNgn > 30000 && wheat.priceNgn < 32000);
});

test('ContentService.marketPrices prioritizes the farmer commodity and local state first', async () => {
  const prisma = {
    farm: { findMany: async () => [] },
    commodityPrice: { findMany: async () => [] },
  };
  const fakeFeed = {
    getPrices: async () => ({
      items: [
        {
          id: 'wfp-rice-kano',
          commodity: 'Rice',
          variant: 'Local Rice',
          market: 'Dawanau',
          state: 'Kano',
          unit: '100 KG',
          priceType: 'Wholesale',
          priceNgn: 92000,
          source: 'WFP / UN HDX Nigeria',
          observedAt: '2026-11-15T00:00:00.000Z',
          previousPriceNgn: 90000,
          changePct: 2.2,
        },
        {
          id: 'wfp-palm-avg',
          commodity: 'Oil Palm',
          variant: 'Palm Oil',
          market: 'Nigeria Avg (10 markets)',
          state: null,
          unit: 'L',
          priceType: 'Retail',
          priceNgn: 3600,
          source: 'WFP / UN HDX Nigeria',
          observedAt: '2026-11-15T00:00:00.000Z',
          previousPriceNgn: 3500,
          changePct: 2.9,
        },
        {
          id: 'wfp-palm-edo',
          commodity: 'Oil Palm',
          variant: 'Palm Oil',
          market: 'Benin New Market',
          state: 'Edo',
          unit: 'L',
          priceType: 'Retail',
          priceNgn: 3400,
          source: 'WFP / UN HDX Nigeria',
          observedAt: '2026-11-15T00:00:00.000Z',
          previousPriceNgn: 3300,
          changePct: 3.0,
        },
      ],
      sources: ['WFP / UN HDX Nigeria'],
      fxRateUsdNgn: 1367.64,
      lastUpdated: '2026-11-15T00:00:00.000Z',
    }),
  };

  const svc = new ContentService(prisma, fakeFeed);
  const res = await svc.marketPrices({
    farmer: { id: 'f1', commodity: 'Oil Palm', state: 'Edo' },
  });

  assert.deepEqual(res.farmerCommodities, ['Oil Palm']);
  assert.equal(res.hasFarmerCropMatch, true);
  assert.equal(res.items[0].id, 'wfp-palm-edo');
  assert.equal(res.items[0].matchesFarmer, true);
  assert.equal(res.items[1].id, 'wfp-palm-avg');
  assert.equal(res.items[2].id, 'wfp-rice-kano');
  assert.equal(res.items[2].matchesFarmer, false);

  const riceOnly = await svc.marketPrices(
    { farmer: { id: 'f1', commodity: 'Oil Palm', state: 'Edo' } },
    'Rice',
  );
  assert.equal(riceOnly.items.length, 1);
  assert.equal(riceOnly.items[0].commodity, 'Rice');
});
