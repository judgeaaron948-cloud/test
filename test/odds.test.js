'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const odds = require('../src/lib/odds');

test('american to decimal', () => {
  assert.equal(odds.americanToDecimal('+100'), 2);
  assert.equal(odds.americanToDecimal('+150'), 2.5);
  assert.equal(odds.americanToDecimal('-100'), 2);
  assert.equal(odds.americanToDecimal('-200'), 1.5);
  assert.equal(odds.americanToDecimal('-110'), 1.9091);
  assert.equal(odds.americanToDecimal('+2500'), 26);
});

test('decimal to american round trips', () => {
  for (const price of [-500, -200, -110, 100, 150, 400, 2500]) {
    const decimal = odds.americanToDecimal(price);
    assert.equal(odds.decimalToAmerican(decimal), price, `round trip failed for ${price}`);
  }
});

test('parse rejects impossible prices', () => {
  // Nothing strictly between -100 and +100 exists in American format.
  assert.equal(odds.parseAmericanOdds('+50'), null);
  assert.equal(odds.parseAmericanOdds('-99'), null);
  assert.equal(odds.parseAmericanOdds('0'), null);
  assert.equal(odds.parseAmericanOdds(''), null);
  assert.equal(odds.parseAmericanOdds('abc'), null);
  assert.equal(odds.parseAmericanOdds(null), null);
});

test('parse accepts loose but valid input', () => {
  assert.equal(odds.parseAmericanOdds('150'), 150);
  assert.equal(odds.parseAmericanOdds('  +150  '), 150);
  assert.equal(odds.parseAmericanOdds('-1,100'), -1100);
  // Decimal odds are converted rather than rejected.
  assert.equal(odds.parseAmericanOdds('1.91'), -110);
  assert.equal(odds.parseAmericanOdds('2.50'), 150);
});

test('unit parsing', () => {
  assert.equal(odds.parseUnits('1.5'), 1.5);
  assert.equal(odds.parseUnits('2u'), 2);
  assert.equal(odds.parseUnits('0'), null);
  assert.equal(odds.parseUnits('-1'), null);
  assert.equal(odds.parseUnits('abc'), null);
  assert.equal(odds.parseUnits('1000'), null, 'absurd stakes are rejected');
});

test('profit excludes the returned stake', () => {
  assert.equal(odds.profitOnWin(1, 2.5), 1.5);
  assert.equal(odds.profitOnWin(2, 1.5), 1);
  assert.equal(odds.totalReturn(1, 2.5), 2.5, 'total return includes the stake');
});

test('net units by outcome', () => {
  assert.equal(odds.netUnits('win', 1, 2.5), 1.5);
  assert.equal(odds.netUnits('loss', 1, 2.5), -1);
  assert.equal(odds.netUnits('push', 1, 2.5), 0);
  assert.equal(odds.netUnits('pending', 1, 2.5), 0);
  assert.equal(odds.netUnits('void', 1, 2.5), 0);
});

test('implied probability matches the break-even rate', () => {
  // -110 is the classic 52.38% break-even number.
  assert.equal(Math.round(odds.impliedProbability('-110') * 10000) / 100, 52.38);
  assert.equal(odds.impliedProbability('+100'), 0.5);
});

test('parlay combines legs multiplicatively', () => {
  // Two -110 legs ≈ +264.
  assert.equal(odds.parlayOdds(['-110', '-110']), 264);
  assert.equal(odds.parlayOdds([]), null);
});

test('no-vig strips the overround', () => {
  const fair = odds.noVigProbability('-110', '-110');
  assert.equal(fair.a, 0.5);
  assert.equal(fair.b, 0.5);
});
