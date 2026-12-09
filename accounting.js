/*
 * Accounting: shipping cost and tax per parcel, monthly totals, and the
 * Subivi invoice check. Costs are saved on the Shopify order in the metafield
 * shipment_tracker.costs as JSON: { "<tracking number>": { shipping, tax, currency, source, invoice, updatedAt } }.
 * The pure helpers at the top are also used by the tests in Node.
 */

/* ---------- pure helpers ---------- */

/** "₪1,234.50", "12,5", 12.5, "(3.00)" -> number, or null when empty. */
function parseAmount(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  var s = String(v).trim();
  var neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[^\d\-.,()]/g, ''));
  s = s.replace(/[^\d.,]/g, '');
  if (!s) return null;
  if (s.indexOf(',') >= 0 && s.indexOf('.') >= 0) {
    // the last separator is the decimal one
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (s.indexOf(',') >= 0) {
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  }
  var n = parseFloat(s);
  return isNaN(n) ? null : (neg ? -n : n);
}

function round2(n) { return Math.round((n || 0) * 100) / 100; }

function normTracking(v) { return String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, ''); }

/** "#6920", "6920", "PTC6920" -> "6920" (digits only). */
function normOrder(v) { var m = String(v == null ? '' : v).match(/\d{3,}/); return m ? m[0] : ''; }

/** Find the header row: the first of the top 20 rows with at least 3 text cells. */
function findHeaderRow(rows) {
  for (var i = 0; i < Math.min(rows.length, 20); i++) {
    var text = (rows[i] || []).filter(function (c) { return typeof c === 'string' && c.trim() && isNaN(Number(c)); });
    if (text.length >= 3) return i;
  }
  return 0;
}

/** Guess what each column is from its header. Roles: tracking, order, shipping, tax, '' (ignore). */
function guessRoles(headers) {
  var roles = headers.map(function (h) {
    h = String(h || '').toLowerCase();
    if (/track|awb|waybill|barcode|shipment (no|number|#)|מעקב|ברקוד/.test(h)) return 'tracking';
    if (/order|הזמנה/.test(h)) return 'order';
    if (/tax|vat|duty|duties|customs|ddp|מע"?מ|מכס|מס/.test(h)) return 'tax';
    if (/ship|freight|postage|delivery|courier|משלוח/.test(h)) return 'shipping';
    return '';
  });
  // No shipping column found: use the first "cost / price / amount" column.
  if (roles.indexOf('shipping') < 0) {
    for (var i = 0; i < headers.length; i++) {
      if (!roles[i] && /cost|price|amount|charge|fee|עלות|מחיר|סכום/.test(String(headers[i] || '').toLowerCase())) { roles[i] = 'shipping'; break; }
    }
  }
  return roles;
}

/**
 * Turn invoice rows into one line per parcel (or per order when there is no tracking column).
 * Rows with the same key are added up, so separate "shipping" and "tax" rows still work.
 */
function invoiceLines(rows, roles) {
  var byKey = {}, order = [];
  rows.forEach(function (r, idx) {
    var line = { tracking: '', order: '', shipping: 0, tax: 0, rows: [idx], hasAmount: false };
    roles.forEach(function (role, c) {
      var v = r[c];
      if (role === 'tracking' && v != null && String(v).trim()) line.tracking = normTracking(v);
      else if (role === 'order' && v != null && String(v).trim()) line.order = normOrder(v);
      else if (role === 'shipping' || role === 'tax') {
        var n = parseAmount(v);
        if (n != null) { line[role] += n; line.hasAmount = true; }
      }
    });
    if (!line.hasAmount || (!line.tracking && !line.order)) return; // totals, blank rows, headers
    var key = line.tracking ? 't:' + line.tracking : 'o:' + line.order;
    if (byKey[key]) {
      byKey[key].shipping += line.shipping; byKey[key].tax += line.tax;
      byKey[key].rows.push(idx); byKey[key].repeated = true;
      if (!byKey[key].order) byKey[key].order = line.order;
    } else { byKey[key] = line; order.push(key); }
  });
  return order.map(function (k) { var l = byKey[k]; l.shipping = round2(l.shipping); l.tax = round2(l.tax); return l; });
}

/**
 * Compare invoice lines with the parcels in Shopify.
 * parcels: [{ orderId, orderName, trackingNumber, origin, originCountry, shippedAt, cost: {shipping,tax}|null }]
 * Returns { lines: [...with status], missing: parcels shipped in `month` from `originCountry` not on the invoice }.
 */
function checkInvoice(lines, parcels, opts) {
  opts = opts || {};
  var tol = opts.tolerance == null ? 0.01 : opts.tolerance;
  var byTracking = {}, byOrder = {};
  parcels.forEach(function (p) {
    var t = normTracking(p.trackingNumber);
    if (t) byTracking[t] = p;
    var o = normOrder(p.orderName);
    (byOrder[o] = byOrder[o] || []).push(p);
  });
  var seen = {};
  var out = lines.map(function (l) {
    var r = { line: l, parcels: [], status: '', diffShipping: null, diffTax: null };
    var p = l.tracking && byTracking[l.tracking];
    if (!p && l.tracking) {
      // Some invoices drop a prefix/suffix; accept a match on the last 12 characters.
      var tail = l.tracking.slice(-12);
      if (tail.length >= 10) {
        for (var t in byTracking) { if (t.slice(-12) === tail) { p = byTracking[t]; break; } }
      }
    }
    if (p) r.parcels = [p];
    else if (l.order && byOrder[l.order]) {
      r.parcels = byOrder[l.order].filter(function (x) { return !opts.originCountry || x.originCountry === opts.originCountry; });
      if (!r.parcels.length) r.parcels = byOrder[l.order];
      r.byOrder = true;
    }
    if (!r.parcels.length) { r.status = 'not_found'; return r; }
    r.parcels.forEach(function (x) { seen[x.key || x.trackingNumber] = (seen[x.key || x.trackingNumber] || 0) + 1; });
    var withCost = r.parcels.filter(function (x) { return x.cost; });
    if (!withCost.length) { r.status = 'not_recorded'; return r; }
    var recShip = 0, recTax = 0;
    withCost.forEach(function (x) { recShip += x.cost.shipping || 0; recTax += x.cost.tax || 0; });
    r.recordedShipping = round2(recShip); r.recordedTax = round2(recTax);
    r.diffShipping = round2(l.shipping - recShip); r.diffTax = round2(l.tax - recTax);
    r.status = Math.abs(r.diffShipping) <= tol && Math.abs(r.diffTax) <= tol ? 'match' : 'different';
    if (withCost.length < r.parcels.length && r.status === 'match') r.status = 'different';
    return r;
  });
  out.forEach(function (r) {
    if (r.parcels.some(function (x) { return seen[x.key || x.trackingNumber] > 1; })) r.billedTwice = true;
  });
  var missing = parcels.filter(function (p) {
    return !seen[p.key || p.trackingNumber] &&
      (!opts.month || String(p.shippedAt || '').slice(0, 7) === opts.month) &&
      (!opts.originCountry || p.originCountry === opts.originCountry);
  });
  return { lines: out, missing: missing };
}

if (typeof module !== 'undefined') {
  module.exports = { parseAmount: parseAmount, normTracking: normTracking, normOrder: normOrder, findHeaderRow: findHeaderRow,
    guessRoles: guessRoles, invoiceLines: invoiceLines, checkInvoice: checkInvoice, round2: round2 };
}

/* ---------- browser UI ---------- */

if (typeof document !== 'undefined') (function () {
  var SHEETJS = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
  var A = { month: '', from: 'IL', currency: localStorage.getItem('acct.currency') || 'USD', invoice: null, result: null, saving: {} };
  var $ = function (id) { return document.getElementById(id); };
  var money = function (n) { return n == null ? '–' : (Math.round(n * 100) / 100).toFixed(2); };
  var monthLabel = function (m) { var d = new Date(m + '-15T00:00:00Z'); return d.toLocaleString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }); };

  /** Every parcel from the loaded orders, with its saved cost. */
  function allParcels() {
    var out = [];
    (window.S.orders || []).forEach(function (o) {
      var costs = (window.S.costs || {})[o.id] || {};
      o.parcels.forEach(function (p) {
        out.push({ key: o.id + '|' + p.trackingNumber, orderId: o.id, orderName: o.name, customerName: o.customerName,
          trackingNumber: p.trackingNumber, carrier: p.carrier, origin: p.origin, originCountry: p.originCountry,
          shippedAt: p.shippedAt, shipCountry: o.shipCountry, cost: costs[p.trackingNumber] || null });
      });
    });
    return out;
  }

  function months(parcels) {
    var m = {}; parcels.forEach(function (p) { if (p.shippedAt) m[p.shippedAt.slice(0, 7)] = 1; });
    return Object.keys(m).sort().reverse();
  }

  function fromOk(p) { return A.from === 'all' || (A.from === 'IL' ? p.originCountry === 'IL' : p.originCountry !== 'IL'); }

  window.renderAccounting = function () {
    var parcels = allParcels();
    var ms = months(parcels);
    if (!A.month || ms.indexOf(A.month) < 0) {
      var prev = new Date(); prev.setUTCDate(1); prev.setUTCMonth(prev.getUTCMonth() - 1);
      var want = prev.toISOString().slice(0, 7);
      A.month = ms.indexOf(want) >= 0 ? want : (ms[0] || want);
    }
    $('a-month').innerHTML = ms.map(function (m) { return '<option value="' + m + '"' + (m === A.month ? ' selected' : '') + '>' + monthLabel(m) + '</option>'; }).join('');
    $('a-from').value = A.from;
    $('a-currency').value = A.currency;

    var list = parcels.filter(function (p) { return (p.shippedAt || '').slice(0, 7) === A.month && fromOk(p); })
      .sort(function (a, b) { return a.shippedAt < b.shippedAt ? -1 : 1; });
    var ship = 0, tax = 0, missing = 0;
    list.forEach(function (p) { if (p.cost) { ship += p.cost.shipping || 0; tax += p.cost.tax || 0; } else missing++; });
    $('a-tiles').innerHTML =
      tile('Parcels shipped', list.length) + tile('Shipping', money(ship) + ' ' + esc(A.currency)) +
      tile('Taxes', money(tax) + ' ' + esc(A.currency)) + tile('Total', money(ship + tax) + ' ' + esc(A.currency)) +
      tile('No cost yet', missing);
    $('a-rows').innerHTML = list.length ? list.map(function (p) {
      var c = p.cost || {};
      var st = A.saving[p.key];
      return '<tr data-key="' + esc(p.key) + '">' +
        '<td><a href="shopify://admin/orders/' + esc(p.orderId.split('/').pop()) + '" target="_top"><b>' + esc(p.orderName) + '</b></a><div class="muted">' + esc(p.customerName) + '</div></td>' +
        '<td>' + fmtDay(p.shippedAt) + '<div class="muted">' + esc(p.origin) + ' → ' + esc(p.shipCountry) + '</div></td>' +
        '<td class="wide">' + esc(p.carrier) + ' <span class="muted">' + esc(p.trackingNumber) + '</span></td>' +
        '<td data-l="Shipping"><input class="amt" data-f="shipping" inputmode="decimal" value="' + (c.shipping != null ? money(c.shipping) : '') + '"></td>' +
        '<td data-l="Tax"><input class="amt" data-f="tax" inputmode="decimal" value="' + (c.tax != null ? money(c.tax) : '') + '"></td>' +
        '<td class="muted wide">' + (st ? esc(st) : c.source === 'invoice' ? 'From invoice ' + esc(c.invoice || '') : c.source ? 'Entered by hand' : '') + '</td></tr>';
    }).join('') : '<tr><td colspan="6" class="empty">No parcels shipped in ' + esc(monthLabel(A.month)) + ' from here.</td></tr>';
    renderInvoice();
  };

  function tile(label, value) { return '<div class="tile"><span class="muted">' + label + '</span><b>' + value + '</b></div>'; }
  function fmtDay(iso) { return iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '–'; }

  /** Save cost entries. updates: [{ orderId, tracking, shipping, tax, source, invoice }] */
  async function saveCosts(updates) {
    var byOrder = {};
    updates.forEach(function (u) {
      var cur = byOrder[u.orderId] || JSON.parse(JSON.stringify((window.S.costs || {})[u.orderId] || {}));
      if (u.shipping == null && u.tax == null) delete cur[u.tracking];
      else cur[u.tracking] = { shipping: u.shipping, tax: u.tax, currency: A.currency, source: u.source, invoice: u.invoice || undefined, updatedAt: new Date().toISOString() };
      byOrder[u.orderId] = cur;
    });
    var ids = Object.keys(byOrder);
    for (var i = 0; i < ids.length; i += 25) {
      var batch = ids.slice(i, i + 25).map(function (id) {
        return { ownerId: id, namespace: 'shipment_tracker', key: 'costs', type: 'json', value: JSON.stringify(byOrder[id]) };
      });
      var res = await fetch('shopify:admin/api/2026-10/graphql.json', { method: 'POST', body: JSON.stringify({
        query: 'mutation($m:[MetafieldsSetInput!]!){metafieldsSet(metafields:$m){userErrors{field message}}}', variables: { m: batch } }) });
      var body = await res.json();
      var errs = body.errors || (body.data && body.data.metafieldsSet.userErrors) || [];
      if (errs.length) throw new Error(JSON.stringify(errs).slice(0, 300));
      batch.forEach(function (b) { window.S.costs[b.ownerId] = byOrder[b.ownerId]; });
    }
  }

  // Save a row when one of its amounts changes.
  $('a-rows').addEventListener('change', async function (e) {
    var tr = e.target.closest('tr[data-key]'); if (!tr) return;
    var key = tr.dataset.key, p = allParcels().filter(function (x) { return x.key === key; })[0]; if (!p) return;
    var ins = tr.querySelectorAll('input.amt');
    var shipping = parseAmount(ins[0].value), tax = parseAmount(ins[1].value);
    if (ins[0].value.trim() && shipping == null || ins[1].value.trim() && tax == null) { A.saving[key] = 'Not a number'; window.renderAccounting(); return; }
    if (shipping != null && tax == null) tax = 0;
    if (tax != null && shipping == null) shipping = 0;
    A.saving[key] = 'Saving…'; tr.lastElementChild.textContent = 'Saving…';
    try { await saveCosts([{ orderId: p.orderId, tracking: p.trackingNumber, shipping: shipping, tax: tax, source: 'manual' }]); A.saving[key] = 'Saved'; }
    catch (err) { A.saving[key] = 'Not saved: ' + err.message; }
    window.renderAccounting();
  });

  $('a-month').onchange = function () { A.month = this.value; A.saving = {}; window.renderAccounting(); };
  $('a-from').onchange = function () { A.from = this.value; window.renderAccounting(); };
  $('a-currency').onchange = function () { A.currency = this.value.trim().toUpperCase() || 'USD'; localStorage.setItem('acct.currency', A.currency); window.renderAccounting(); };

  /* ----- invoice check ----- */

  function loadSheetJS() {
    if (window.XLSX) return Promise.resolve();
    return new Promise(function (ok, fail) {
      var s = document.createElement('script'); s.src = SHEETJS; s.onload = ok;
      s.onerror = function () { fail(new Error('Could not load the Excel reader')); };
      document.head.appendChild(s);
    });
  }

  $('a-file').onchange = async function () {
    var f = this.files[0]; if (!f) return;
    $('a-inv-msg').textContent = 'Reading ' + f.name + '…';
    try {
      await loadSheetJS();
      var wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
      A.invoice = { name: f.name, wb: wb, sheet: wb.SheetNames[0] };
      useSheet();
    } catch (err) { $('a-inv-msg').textContent = 'Could not read that file: ' + err.message; }
  };

  function useSheet() {
    var ws = A.invoice.wb.Sheets[A.invoice.sheet];
    var rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
    var h = findHeaderRow(rows);
    var headers = (rows[h] || []).map(function (x) { return x == null ? '' : String(x); });
    var width = rows.reduce(function (m, r) { return Math.max(m, r.length); }, headers.length);
    while (headers.length < width) headers.push('Column ' + (headers.length + 1));
    var saved = JSON.parse(localStorage.getItem('acct.roles') || '{}');
    var sig = headers.join('|');
    A.invoice.headers = headers;
    A.invoice.rows = rows.slice(h + 1);
    A.invoice.roles = saved[sig] || guessRoles(headers);
    A.invoice.sig = sig;
    A.result = null;
    renderInvoice();
  }

  var ROLE_LABELS = { '': '–', tracking: 'Tracking number', order: 'Order number', shipping: 'Shipping', tax: 'Tax / duty' };

  function renderInvoice() {
    var inv = A.invoice;
    if (!inv) { $('a-map').innerHTML = ''; $('a-result').innerHTML = ''; return; }
    var sheets = inv.wb.SheetNames.length > 1 ? 'Sheet <select id="a-sheet">' + inv.wb.SheetNames.map(function (n) { return '<option' + (n === inv.sheet ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('') + '</select> ' : '';
    var preview = inv.rows.slice(0, 4);
    $('a-inv-msg').textContent = inv.name + ': ' + inv.rows.length + ' rows. Check what each column is, then press Check invoice.';
    $('a-map').innerHTML = '<div style="margin:8px 0">' + sheets + '</div><div style="overflow:auto"><table class="map"><thead><tr>' +
      inv.headers.map(function (hd, i) {
        return '<th>' + esc(hd) + '<br><select data-col="' + i + '">' + Object.keys(ROLE_LABELS).map(function (r) {
          return '<option value="' + r + '"' + (inv.roles[i] === r ? ' selected' : '') + '>' + ROLE_LABELS[r] + '</option>'; }).join('') + '</select></th>';
      }).join('') + '</tr></thead><tbody>' +
      preview.map(function (r) { return '<tr>' + inv.headers.map(function (_, i) { return '<td>' + esc(cell(r[i])) + '</td>'; }).join('') + '</tr>'; }).join('') +
      '</tbody></table></div><div style="margin-top:10px"><button id="a-run">Check invoice</button></div>';
    if (A.result) renderResult();
    else $('a-result').innerHTML = '';
  }

  function cell(v) { return v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? '' : v; }

  $('a-map').addEventListener('change', function (e) {
    if (e.target.id === 'a-sheet') { A.invoice.sheet = e.target.value; useSheet(); return; }
    var c = e.target.dataset.col; if (c == null) return;
    A.invoice.roles[+c] = e.target.value;
    var saved = JSON.parse(localStorage.getItem('acct.roles') || '{}'); saved[A.invoice.sig] = A.invoice.roles;
    localStorage.setItem('acct.roles', JSON.stringify(saved));
    A.result = null; $('a-result').innerHTML = '';
  });

  $('a-map').addEventListener('click', function (e) {
    if (e.target.id !== 'a-run') return;
    var roles = A.invoice.roles;
    if (roles.indexOf('tracking') < 0 && roles.indexOf('order') < 0) { $('a-result').innerHTML = '<div class="err" style="display:block">Pick the tracking number or order number column.</div>'; return; }
    if (roles.indexOf('shipping') < 0 && roles.indexOf('tax') < 0) { $('a-result').innerHTML = '<div class="err" style="display:block">Pick at least one amount column (Shipping or Tax).</div>'; return; }
    var lines = invoiceLines(A.invoice.rows, roles);
    A.result = checkInvoice(lines, allParcels(), { month: A.month, originCountry: 'IL' });
    renderResult();
  });

  var STATUS = { match: ['Matches', 'green'], different: ['Different', 'red'], not_recorded: ['No cost saved yet', 'amber'], not_found: ['Not in Shopify', 'red'] };

  function renderResult() {
    var res = A.result, count = { match: 0, different: 0, not_recorded: 0, not_found: 0 }, invShip = 0, invTax = 0;
    res.lines.forEach(function (r) { count[r.status]++; invShip += r.line.shipping; invTax += r.line.tax; });
    var fillable = res.lines.filter(function (r) { return r.status === 'not_recorded' && r.parcels.length === 1; });
    var order = { different: 0, not_found: 1, not_recorded: 2, match: 3 };
    var lines = res.lines.slice().sort(function (a, b) { return order[a.status] - order[b.status]; });
    $('a-result').innerHTML =
      '<div class="tiles" style="margin-top:14px">' + tile('Invoice lines', res.lines.length) + tile('Invoice total', money(invShip + invTax)) +
      tile('Matches', count.match) + tile('Different', count.different) + tile('Not in Shopify', count.not_found) +
      tile('Shipped from Israel in ' + esc(monthLabel(A.month).split(' ')[0]) + ', not on invoice', res.missing.length) + '</div>' +
      (fillable.length ? '<p><button id="a-fill">Save invoice amounts for ' + fillable.length + ' parcel' + (fillable.length > 1 ? 's' : '') + ' with no cost yet</button> <span class="muted" id="a-fill-msg"></span></p>' : '') +
      '<table class="cards"><thead><tr><th>Result</th><th>Order</th><th>Tracking</th><th>Invoice shipping</th><th>Invoice tax</th><th>Saved shipping</th><th>Saved tax</th><th>Difference</th></tr></thead><tbody>' +
      lines.map(function (r) {
        var s = STATUS[r.status], p = r.parcels[0];
        var diff = r.status === 'different' ? money(r.diffShipping + r.diffTax) : '';
        return '<tr><td><span class="badge b-' + s[1] + '">' + s[0] + '</span>' + (r.billedTwice ? '<span class="badge b-red">Billed twice</span>' : '') + (r.line.repeated ? '<div class="muted">' + r.line.rows.length + ' invoice rows</div>' : '') + '</td>' +
          '<td>' + (p ? esc(p.orderName) : esc(r.line.order ? '#' + r.line.order : '–')) + '</td>' +
          '<td class="wide">' + esc(r.line.tracking || (p && r.parcels.length === 1 ? p.trackingNumber : r.parcels.length > 1 ? r.parcels.length + ' parcels' : '–')) + '</td>' +
          '<td data-l="Invoice shipping">' + money(r.line.shipping) + '</td><td data-l="Invoice tax">' + money(r.line.tax) + '</td>' +
          '<td data-l="Saved shipping">' + (r.recordedShipping != null ? money(r.recordedShipping) : '–') + '</td><td data-l="Saved tax">' + (r.recordedTax != null ? money(r.recordedTax) : '–') + '</td>' +
          '<td class="wide">' + (diff ? '<b style="color:var(--red)">' + (r.diffShipping + r.diffTax > 0 ? '+' : '') + diff + '</b>' : '') + '</td></tr>';
      }).join('') + '</tbody></table>' +
      (res.missing.length ? '<h3 style="font-size:15px;margin:18px 0 6px">Shipped from Israel in ' + esc(monthLabel(A.month)) + ' but not on this invoice</h3><table><tbody>' +
        res.missing.map(function (p) { return '<tr><td><b>' + esc(p.orderName) + '</b></td><td>' + fmtDay(p.shippedAt) + '</td><td>' + esc(p.carrier) + ' ' + esc(p.trackingNumber) + '</td></tr>'; }).join('') + '</tbody></table>' : '');
  }

  $('a-result').addEventListener('click', async function (e) {
    if (e.target.id !== 'a-fill') return;
    var fillable = A.result.lines.filter(function (r) { return r.status === 'not_recorded' && r.parcels.length === 1; });
    e.target.disabled = true; $('a-fill-msg').textContent = 'Saving…';
    try {
      await saveCosts(fillable.map(function (r) {
        return { orderId: r.parcels[0].orderId, tracking: r.parcels[0].trackingNumber, shipping: r.line.shipping, tax: r.line.tax, source: 'invoice', invoice: A.invoice.name };
      }));
      A.result = checkInvoice(invoiceLines(A.invoice.rows, A.invoice.roles), allParcels(), { month: A.month, originCountry: 'IL' });
      window.renderAccounting();
    } catch (err) { $('a-fill-msg').textContent = 'Not saved: ' + err.message; e.target.disabled = false; }
  });
})();
