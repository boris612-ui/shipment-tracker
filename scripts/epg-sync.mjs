// Looks up ePost Global parcels on epgtrack.com and saves the scans on the Shopify order
// (order metafield shipment_tracker.epg), where the dashboard picks them up.
// Runs on GitHub Actions every few hours. Writes only that metafield: no customer emails, no order changes.
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { parseEpgHtml } = require('../rules.js');

const SHOP = process.env.SHOPIFY_SHOP;
const CLIENT_ID = fs.readFileSync(new URL('../shopify.app.toml', import.meta.url), 'utf8').match(/client_id\s*=\s*"([^"]+)"/)[1];
const SECRET = process.env.SHOPIFY_CLIENT_SECRET;
const API = '2026-10';
const LOOKBACK_DAYS = 120;

if (!SHOP || !SECRET) throw new Error('Set SHOPIFY_SHOP and the SHOPIFY_CLIENT_SECRET secret');

async function getToken() {
  const res = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: SECRET }),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.access_token) throw new Error(`Shopify token request failed (${res.status}): ${JSON.stringify(body).slice(0, 300)}`);
  console.log(`Permissions granted on the store: ${body.scope}`);
  if (!/write_orders/.test(body.scope || '')) console.warn('write_orders is not approved yet: open the app in Shopify admin and accept the new permission.');
  return body.access_token;
}

async function gql(token, query, variables) {
  const res = await fetch(`https://${SHOP}/admin/api/${API}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (body.errors) throw new Error('Shopify: ' + JSON.stringify(body.errors).slice(0, 500));
  return body.data;
}

const ORDERS = `query($cursor:String,$q:String){orders(first:50,after:$cursor,query:$q){pageInfo{hasNextPage endCursor}
  nodes{id name metafield(namespace:"shipment_tracker",key:"epg"){value} fulfillments(first:5){status trackingInfo(first:2){number company}}}}}`;

const SET = `mutation($m:[MetafieldsSetInput!]!){metafieldsSet(metafields:$m){userErrors{field message}}}`;

const isEpg = (t) => /epost|epg/i.test(t.company || '') || /^EPG/i.test(t.number || '');

async function main() {
  const token = await getToken();
  const since = new Date(Date.now() - LOOKBACK_DAYS * 864e5).toISOString().slice(0, 10);
  const q = `created_at:>=${since} AND (fulfillment_status:shipped OR fulfillment_status:partial)`;

  // number -> { order, stored }
  const wanted = new Map();
  let cursor = null;
  do {
    const d = await gql(token, ORDERS, { cursor, q });
    for (const o of d.orders.nodes) {
      const stored = o.metafield ? JSON.parse(o.metafield.value) : {};
      for (const f of o.fulfillments) {
        if (f.status !== 'SUCCESS') continue;
        for (const t of f.trackingInfo) {
          if (!isEpg(t)) continue;
          if (stored[t.number]?.deliveredAt) continue; // delivered: nothing more to check
          wanted.set(t.number, { order: o, stored });
        }
      }
    }
    cursor = d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null;
  } while (cursor);

  const numbers = [...wanted.keys()];
  console.log(`ePost parcels to check: ${numbers.length}`);
  const found = {};
  for (let i = 0; i < numbers.length; i += 20) {
    const res = await fetch('https://epgtrack.com/TrackingShipment/ShipmentData', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: new URLSearchParams({ id: numbers.slice(i, i + 20).join(',') }),
    });
    if (!res.ok) { console.warn(`epgtrack.com answered ${res.status}`); continue; }
    Object.assign(found, parseEpgHtml(await res.text()));
  }

  // Group updates per order, write only what changed.
  const perOrder = new Map();
  for (const [num, data] of Object.entries(found)) {
    const w = wanted.get(num);
    if (!w) continue;
    const before = JSON.stringify(w.stored[num]?.events || []);
    if (before === JSON.stringify(data.events)) continue;
    const next = perOrder.get(w.order.id) || { ...w.stored };
    next[num] = { ...data, checkedAt: new Date().toISOString() };
    perOrder.set(w.order.id, next);
    const latest = data.events[0];
    console.log(`${w.order.name} ${num}: ${latest ? latest.status + ' – ' + latest.message : 'no scans'}`);
  }
  for (const [ownerId, value] of perOrder) {
    const r = await gql(token, SET, { m: [{ ownerId, namespace: 'shipment_tracker', key: 'epg', type: 'json', value: JSON.stringify(value) }] });
    const errs = r.metafieldsSet.userErrors;
    if (errs.length) throw new Error('Saving failed: ' + JSON.stringify(errs));
  }
  console.log(`Updated ${perOrder.size} order(s). Not found on epgtrack.com: ${numbers.filter((n) => !found[n]).join(', ') || 'none'}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
