// One-off check: which carrier tracking pages answer automated lookups from GitHub's servers.
// Prints only HTTP status, size and response shape (no addresses or names), because Actions logs are public.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const n = (k) => process.env[k] || '';
const tests = [
  ['DPD plc', `https://tracking.dpd.de/rest/plc/en_US/${n('DPD')}`],
  ['YunExpress', 'https://services.yuntrack.com/Track/Query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ NumberList: [n('YUN')], CaptchaVerification: '', Year: 0 }) }],
  ['Israel Post json', `https://www.israelpost.co.il/itemtrace.nsf/trackandtraceJSON?openagent&lang=EN&itemcode=${n('ILP')}`],
  ['Israel Post mypost', `https://mypost.israelpost.co.il/itemtrace?itemcode=${n('ILP')}`],
  ['India Post', `https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx`],
  ['Aramex', `https://www.aramex.com/track/results?ShipmentNumber=${n('ARAMEX')}`],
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
  } catch (e) { console.log(`${name}: failed ${e.message}`); }
}
