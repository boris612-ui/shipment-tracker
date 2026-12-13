/**
 * Alert rules. Pure functions, no Google or Shopify calls, so they can be tested anywhere.
 * Input is one Shopify fulfillment (= one parcel) as returned by the GraphQL query in Code.js.
 */

var DEFAULT_RULES = {
  stuckDays: 3,              // no carrier scan for this many days => "No update"
  noScanDays: { IL: 8, IN: 8 }, // label made but never scanned; Israel->USPS takes ~6 days to first US scan
  noScanDaysDefault: 3,
  maxDaysDomestic: 8,        // shipped longer ago than this (same country) => "Taking too long"
  maxDaysInternational: 21,  // same, cross-border
  etaGraceDays: 1,           // past the carrier's estimated delivery by more than this => "Taking too long"
};

var DAY_MS = 24 * 60 * 60 * 1000;

var STATUS_LABELS = {
  Delivered: 'Delivered',
  OutForDelivery: 'Out for delivery',
  InTransit: 'In transit',
  LabelCreated: 'Label created',
  ReadyForPickup: 'Ready for pickup',
  AttemptFailed: 'Delivery attempt failed',
  Failed: 'Delivery failed',
  Delayed: 'Delayed by carrier',
  NoData: 'No tracking data',
};

var FLAG_LABELS = {
  failed_attempt: 'Failed delivery attempt',
  delivery_failed: 'Delivery failed',
  carrier_delay: 'Carrier reports delay',
  pickup_waiting: 'Waiting at pickup point',
  stuck: 'No update',
  no_scan: 'Never scanned by carrier',
  late: 'Taking too long',
  no_tracking: 'Check manually',
};

// Flags worth an email. "no_tracking" only shows on the dashboard.
var EMAIL_FLAGS = ['failed_attempt', 'delivery_failed', 'carrier_delay', 'pickup_waiting', 'stuck', 'no_scan', 'late'];

// Lower = worse. Used to pick an order's headline status when it has several parcels.
var SEVERITY = { Failed: 0, AttemptFailed: 1, Delayed: 2, ReadyForPickup: 3, NoData: 4, LabelCreated: 5, InTransit: 6, OutForDelivery: 7, Delivered: 8 };

var EVENT_TO_STATUS = {
  LABEL_PURCHASED: 'LabelCreated', LABEL_PRINTED: 'LabelCreated', CONFIRMED: 'LabelCreated',
  CARRIER_PICKED_UP: 'InTransit', IN_TRANSIT: 'InTransit',
  OUT_FOR_DELIVERY: 'OutForDelivery', READY_FOR_PICKUP: 'ReadyForPickup',
  ATTEMPTED_DELIVERY: 'AttemptFailed', DELAYED: 'Delayed', FAILURE: 'Failed',
  DELIVERED: 'Delivered', PICKED_UP: 'Delivered',
};
var NOT_A_SCAN = { LABEL_PURCHASED: 1, LABEL_PRINTED: 1, CONFIRMED: 1 };

/**
 * Where a parcel really ships from. Items made to order in India are fulfilled from the
 * "Israel" location in Shopify, so they are recognised by carrier or by an India Post number (..IN).
 * source: subivi (Israel, FedEx/USPS), israel_other (Israel Post etc.), india, tops (US), other.
 */
function shipSource(f) {
  var t = (f.trackingInfo || [])[0] || {};
  var carrier = String(t.company || ''), number = String(t.number || '').toUpperCase().replace(/\s/g, '');
  var locName = (f.location && f.location.name) || '';
  var country = (f.location && f.location.address && f.location.address.countryCode) || '';
  if (/india\s*post|\bdpd\b|aramex|yun\s*express/i.test(carrier) || /aramex|yuntrack/i.test(t.url || '') || /^[A-Z]{2}\d{9}IN$/.test(number)) return { origin: 'India', originCountry: 'IN', source: 'india' };
  if (country === 'IL') return { origin: locName || 'Israel', originCountry: 'IL', source: /fedex|usps/i.test(carrier) ? 'subivi' : 'israel_other' };
  if (country === 'US') return { origin: locName, originCountry: 'US', source: 'tops' };
  return { origin: locName, originCountry: country, source: 'other' };
}

var SOURCE_LABELS = { subivi: 'Israel, Subivi (FedEx/USPS)', israel_other: 'Israel, other (Israel Post…)', india: 'India', tops: 'TOpS', other: 'Other' };

function daysBetween_(fromIso, now) {
  return fromIso ? (now.getTime() - new Date(fromIso).getTime()) / DAY_MS : null;
}

/** One parcel: normalised status, latest event, and the list of alert flags. */
function parcelState(f, destCountry, rules, now) {
  rules = rules || DEFAULT_RULES;
  now = now || new Date();
  var events = (f.events && f.events.nodes) || [];          // newest first
  var latest = events[0] || null;
  var lastScan = null;
  for (var i = 0; i < events.length; i++) {
    if (!NOT_A_SCAN[events[i].status]) { lastScan = events[i]; break; }
  }
  var src = shipSource(f);
  var origin = src.originCountry;

  var status;
  if (f.deliveredAt) status = 'Delivered';
  else if (latest) status = EVENT_TO_STATUS[latest.status] || 'InTransit';
  else if (f.displayStatus === 'DELIVERED') status = 'Delivered';
  else status = 'NoData';

  var flags = [];
  if (status !== 'Delivered') {
    // Any failed attempt in the history counts, even if newer scans came after it
    // (e.g. attempted twice, then held or sent back).
    var hadAttempt = events.some(function (e) { return e.status === 'ATTEMPTED_DELIVERY'; });
    if (status === 'AttemptFailed' || hadAttempt) flags.push('failed_attempt');
    if (status === 'Failed') flags.push('delivery_failed');
    if (status === 'Delayed') flags.push('carrier_delay');
    if (status === 'ReadyForPickup') flags.push('pickup_waiting');
    if (status === 'NoData') flags.push('no_tracking');

    if (lastScan) {
      if (status !== 'ReadyForPickup' && daysBetween_(lastScan.happenedAt, now) >= rules.stuckDays) flags.push('stuck');
    } else if (status === 'LabelCreated') {
      var limit = rules.noScanDays[origin] != null ? rules.noScanDays[origin] : rules.noScanDaysDefault;
      if (daysBetween_(f.createdAt, now) >= limit) flags.push('no_scan');
    }

    var intl = origin && destCountry && origin !== destCountry;
    var maxDays = intl ? rules.maxDaysInternational : rules.maxDaysDomestic;
    var etaLate = f.estimatedDeliveryAt && daysBetween_(f.estimatedDeliveryAt, now) > rules.etaGraceDays;
    if (etaLate || daysBetween_(f.createdAt, now) > maxDays) flags.push('late');
  }

  var tracking = (f.trackingInfo || [])[0] || {};
  return {
    id: f.id,
    trackingNumber: tracking.number || '',
    carrier: tracking.company || '',
    trackingUrl: tracking.url || (tracking.number ? 'https://t.17track.net/en#nums=' + encodeURIComponent(tracking.number) : ''),
    origin: src.origin,
    originCountry: origin,
    source: src.source,
    shippedAt: f.createdAt,
    status: status,
    lastEvent: latest ? latest.message : null,
    lastEventAt: latest ? latest.happenedAt : null,
    lastLocation: latest ? [latest.city, latest.country].filter(Boolean).join(', ') : null,
    daysSinceScan: lastScan ? Math.floor(daysBetween_(lastScan.happenedAt, now)) : null,
    eta: f.estimatedDeliveryAt || null,
    deliveredAt: f.deliveredAt || (status === 'Delivered' ? ((events.filter(function (e) { return e.status === 'DELIVERED'; })[0] || {}).happenedAt || null) : null),
    lastMile: f.lastMile || null,
    flags: flags,
  };
}

/** One order: its parcels (duplicates removed) and a headline status. */
function orderState(o, rules, now) {
  var dest = (o.shippingAddress && o.shippingAddress.countryCodeV2) || '';
  var seen = {};
  var parcels = [];
  // Newest fulfillment first, so a re-entered tracking number keeps its latest copy.
  var fs = (o.fulfillments || []).slice().sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
  fs.forEach(function (f) {
    if (f.status && f.status !== 'SUCCESS') return;            // cancelled / errored fulfillments
    var p = parcelState(f, dest, rules, now);
    var key = p.trackingNumber || p.id;
    if (!p.trackingNumber && p.status === 'NoData') return;   // fulfilled without tracking (pickup, local delivery)
    if (seen[key]) return;
    seen[key] = true;
    parcels.push(p);
  });
  var worst = parcels.reduce(function (a, p) { return SEVERITY[p.status] < SEVERITY[a] ? p.status : a; }, 'Delivered');
  return {
    id: o.id,
    name: o.name,
    createdAt: o.createdAt,
    customerName: (o.customer && o.customer.displayName) || '',
    customerEmail: o.email || '',
    shipCountry: dest,
    status: parcels.length ? worst : 'NoData',
    parcelCount: parcels.length,
    deliveredCount: parcels.filter(function (p) { return p.status === 'Delivered'; }).length,
    needsAttention: parcels.some(function (p) { return p.flags.length > 0; }),
    parcels: parcels,
  };
}

// ---------- ePost Global ----------
// Shopify gets no scans for ePost Global, so Code.js reads them from epgtrack.com (the public tracking page)
// and these helpers turn them into the same shape as Shopify's events.

function epgEventStatus(ev) {
  var t = ((ev.ECategory || '') + ' ' + (ev.Event || '')).toLowerCase();
  if (/out for delivery/.test(t)) return 'OUT_FOR_DELIVERY';
  if (/attempt|notice left|no access|recipient not available/.test(t)) return 'ATTEMPTED_DELIVERY';
  if (/exception|return(ed)? to sender|undeliverable|refused|lost|damaged|delivery failed/.test(t)) return 'FAILURE';
  if (/ready for pick|available for pick|awaiting collection|pickup point|collect/.test(t)) return 'READY_FOR_PICKUP';
  if (/delivered/.test(t)) return 'DELIVERED';
  if (/data received|label created|manifest received/.test(t)) return 'CONFIRMED';
  return 'IN_TRANSIT';
}

/** Parse the HTML epgtrack.com returns for a batch of numbers into {EPG number: parcel data}. */
function parseEpgHtml(html) {
  var out = {};
  var re = /'(\{&quot;ID&quot;[\s\S]*?\})'\)/g;
  var m;
  while ((m = re.exec(html))) {
    var j;
    try { j = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')); } catch (e) { continue; }
    var events = (j.Events || []).map(function (e) {
      return { status: epgEventStatus(e), happenedAt: e.EventDT ? e.EventDT.replace(/(\.\d+)?$/, 'Z') : null,
        message: (e.Event || '').replace(/\s+/g, ' ').trim(), city: e.Loc || null, country: null };
    }).sort(function (a, b) { return a.happenedAt < b.happenedAt ? 1 : -1; });
    var delivered = events.filter(function (e) { return e.status === 'DELIVERED'; })[0];
    out[j.Ref] = { events: events, deliveredAt: delivered ? delivered.happenedAt : null,
      lastMileCarrier: j.Vendor || '', lastMileNumber: j.Track || '', lastMileUrl: j.VendorTrackingUrl || '' };
  }
  return out;
}

/** Put ePost data onto a Shopify fulfillment so the normal rules apply to it. */
function mergeEpg(f, epg) {
  if (!epg) return f;
  var copy = JSON.parse(JSON.stringify(f));
  copy.events = { nodes: epg.events };
  copy.deliveredAt = copy.deliveredAt || epg.deliveredAt;
  copy.lastMile = epg.lastMileNumber ? { carrier: epg.lastMileCarrier, number: epg.lastMileNumber, url: epg.lastMileUrl } : null;
  return copy;
}

if (typeof module !== 'undefined') {
  module.exports = { parseEpgHtml: parseEpgHtml, mergeEpg: mergeEpg, epgEventStatus: epgEventStatus, parcelState: parcelState, orderState: orderState, DEFAULT_RULES: DEFAULT_RULES, EMAIL_FLAGS: EMAIL_FLAGS, shipSource: shipSource };
}
