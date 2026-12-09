const test = require('node:test');
const assert = require('node:assert');
const A = require('../accounting.js');

test('parseAmount handles currency and separators', () => {
  assert.equal(A.parseAmount('₪1,234.50'), 1234.5);
  assert.equal(A.parseAmount('12,5'), 12.5);
  assert.equal(A.parseAmount('1.234,56'), 1234.56);
  assert.equal(A.parseAmount('1,234'), 1234);
  assert.equal(A.parseAmount('$ 18.40'), 18.4);
  assert.equal(A.parseAmount('(3.00)'), -3);
  assert.equal(A.parseAmount(7), 7);
  assert.equal(A.parseAmount(''), null);
  assert.equal(A.parseAmount('abc'), null);
});

test('header row and column guesses', () => {
  const rows = [['Subivi invoice Nov 2026'], [], ['Date', 'Order #', 'Tracking Number', 'Shipping Cost', 'VAT', 'Customs duty']];
  assert.equal(A.findHeaderRow(rows), 2);
  assert.deepEqual(A.guessRoles(rows[2]), ['', 'order', 'tracking', 'shipping', 'tax', 'tax']);
  assert.deepEqual(A.guessRoles(['Ref', 'AWB', 'Amount']), ['', 'tracking', 'shipping']);
});

test('invoice lines add up repeated rows and skip totals', () => {
  const roles = ['order', 'tracking', 'shipping', 'tax'];
  const lines = A.invoiceLines([
    ['#6920', '7712 3456 7890', 20, 3],
    ['#6920', '771234567890', 1.5, null],
    ['Total', null, 21.5, 3],
    ['#6891', null, 15, 0],
  ], roles);
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[0].tracking, lines[0].shipping, lines[0].tax, lines[0].repeated], ['771234567890', 21.5, 3, true]);
  assert.equal(lines[1].order, '6891');
});

test('checkInvoice statuses and missing parcels', () => {
  const parcels = [
    { orderId: 'o1', orderName: '#6920', trackingNumber: '771234567890', source: 'subivi', shippedAt: '2026-11-03T10:00:00Z', cost: { shipping: 21.5, tax: 3 } },
    { orderId: 'o2', orderName: '#6912', trackingNumber: '771234567891', source: 'subivi', shippedAt: '2026-11-05T10:00:00Z', cost: { shipping: 20, tax: 0 } },
    { orderId: 'o3', orderName: '#6891', trackingNumber: '771234567892', source: 'subivi', shippedAt: '2026-11-06T10:00:00Z', cost: null },
    { orderId: 'o4', orderName: '#6907', trackingNumber: '771234567893', source: 'subivi', shippedAt: '2026-11-07T10:00:00Z', cost: null },
    { orderId: 'o5', orderName: '#6909', trackingNumber: '9400111', source: 'tops', shippedAt: '2026-11-07T10:00:00Z', cost: null },
  ];
  const lines = [
    { tracking: '771234567890', order: '', shipping: 21.5, tax: 3, rows: [0] },
    { tracking: '771234567891', order: '', shipping: 22, tax: 0, rows: [1] },
    { tracking: '', order: '6891', shipping: 15, tax: 0, rows: [2] },
    { tracking: '999999999999', order: '', shipping: 9, tax: 0, rows: [3] },
  ];
  const r = A.checkInvoice(lines, parcels, { month: '2026-11', source: 'subivi' });
  assert.deepEqual(r.lines.map(x => x.status), ['match', 'different', 'not_recorded', 'not_found']);
  assert.equal(r.lines[1].diffShipping, 2);
  assert.deepEqual(r.missing.map(p => p.orderName), ['#6907']);
});

const R = require('../rules.js');
test('shipSource recognises India, Israel Post, Subivi and TOpS', () => {
  const il = { name: 'Israel', address: { countryCode: 'IL' } }, us = { name: 'TOpS', address: { countryCode: 'US' } };
  const f = (company, number, location) => ({ location, trackingInfo: [{ company, number }] });
  assert.equal(R.shipSource(f('Other', 'LP991994555IN', il)).source, 'india');
  assert.equal(R.shipSource(f('DPD', '01475244684521', il)).origin, 'India');
  assert.equal(R.shipSource(f('Israel Post', '01006287426US', il)).source, 'israel_other');
  assert.equal(R.shipSource(f('FedEx', '386410202780', il)).source, 'subivi');
  assert.equal(R.shipSource(f('USPS', '9200190389598100255305', il)).source, 'subivi');
  assert.equal(R.shipSource(f('USPS', '9214490374015501017438', us)).source, 'tops');
});
test('Aramex and YunExpress from the Israel location are India', () => {
  const il = { name: 'Israel', address: { countryCode: 'IL' } };
  assert.equal(R.shipSource({ location: il, trackingInfo: [{ company: 'Other', number: '37318213096', url: 'https://www.aramex.com/' }] }).source, 'india');
  assert.equal(R.shipSource({ location: il, trackingInfo: [{ company: 'YunExpress', number: 'GFUS01083384916486' }] }).source, 'india');
});
