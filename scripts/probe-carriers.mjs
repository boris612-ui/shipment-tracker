// One-off check: which carrier tracking pages answer automated lookups from GitHub's servers.
// Prints only HTTP status, size and response shape (no addresses or names), because Actions logs are public.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const n = (k) => process.env[k] || '';
const tests = [
  ['DPD status page', `https://tracking.dpd.de/status/en_US/parcel/${n('DPD')}`],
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
    try { info += ' JSON ' + shape(JSON.parse(text)); } catch { info += ' text: ' + 'has number=' + text.includes(n('DPD')) + ' words=' + (text.match(/delivered|in transit|out for delivery|zugestellt|parcelLifeCycle|statusInfo|g-recaptcha|captcha-container|Please verify/gi) || []).slice(0, 8).join('|') + ' ' + (/captcha|cloudflare|challenge|access denied|incapsula|akamai/i.exec(text) || ['no block words'])[0]; }
    console.log(`${name}: HTTP ${res.status}, ${info}`);
  } catch (e) { console.log(`${name}: failed ${e.message} ${e.cause ? (e.cause.code || e.cause.message) : ''}`); }
}
