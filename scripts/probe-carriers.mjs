// One-off check: which carrier tracking pages answer automated lookups from GitHub's servers.
// Prints only HTTP status, size and response shape (no addresses or names), because Actions logs are public.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const n = (k) => process.env[k] || '';
const tests = [
  ['DPD plc', `https://tracking.dpd.de/rest/plc/en_US/${n('DPD')}`],
  ['DPD status page', `https://tracking.dpd.de/status/en_US/parcel/${n('DPD')}`],
  ['DPD NL', `https://www.dpdgroup.com/nl/mydpd/my-parcels/track?lang=en&parcelNumber=${n('DPD')}`],
  ['YunExpress GET', `https://services.yuntrack.com/Track/Query?NumberList=${n('YUN')}`],
  ['YunExpress page', `https://www.yuntrack.com/parcelTracking?id=${n('YUN')}`],
  ['India Post home', 'https://www.indiapost.gov.in/'],
  ['India Post new', `https://www.indiapost.gov.in/track-result/article-number/${n('INP')}`],
];
function shape(v, d = 0) {
  if (Array.isArray(v)) return `[${v.length}${v.length ? ' x ' + shape(v[0], d + 1) : ''}]`;
  if (v && typeof v === 'object') return d > 2 ? '{…}' : '{' + Object.keys(v).slice(0, 12).map((k) => k + ':' + shape(v[k], d + 1)).join(', ') + '}';
  return typeof v;
}
for (const [name, url, opts = {}] of tests) {
  try {
    const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, Accept: 'application/json,text/html,*/*', ...(opts.headers || {}) }, signal: AbortSignal.timeout(20000) });
    const text = await res.text();
    let info = `${text.length} bytes, ${res.headers.get('content-type')}`;
    try { info += ' JSON ' + shape(JSON.parse(text)); } catch { info += ' text: ' + (/captcha|cloudflare|challenge|access denied|incapsula|akamai/i.exec(text) || ['no block words'])[0]; }
    console.log(`${name}: HTTP ${res.status}, ${info}`);
  } catch (e) { console.log(`${name}: failed ${e.message} ${e.cause ? (e.cause.code || e.cause.message) : ''}`); }
}
