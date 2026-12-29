// A standalone vector report. All displayed values come from local aggregate
// counters and validated object IDs. It embeds no scripts or remote assets.
const zone = 'America/New_York';
const format = opts => {
  const printer = new Intl.DateTimeFormat('en-US', { timeZone: zone, ...opts });
  return seconds => printer.format(seconds * 1000);
};
const date = format({ month: 'short', day: 'numeric' });
const clock = format({ hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
const instant = format({ dateStyle: 'medium', timeStyle: 'short' });
const count = n => n.toLocaleString('en-US');
const compact = n => n >= 1e9 ? +(n / 1e9).toFixed(1) + 'B'
  : n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? +(n / 1e3).toFixed(1) + 'k' : String(n);
const lines = b => b.testLines + b.docLines + b.otherLines;
const part = (n, all) => !all ? '—' : (100 * n / all).toFixed(1) + '%';
const plural = (n, unit) => count(n) + ' ' + unit + (n === 1 ? '' : 's');
function elapsed(seconds) {
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600), m = Math.floor(whole / 60) % 60;
  if (h >= 48) return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
  if (h) return h + 'h ' + m + 'm';
  return m ? m + 'm ' + (whole % 60) + 's' : (whole % 60) + 's';
}

const escXml = s => String(s).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);
const hexRef = /^[0-9a-fA-F]{7,40}$/;
const maxBins = 366;
const maxEpoch = 8.64e12;
const countKeys = ['commits', 'added', 'removed', 'binaryFiles', 'bulkCommits',
  'bulkLines', 'testLines', 'docLines', 'otherLines'];
const isCount = n => Number.isSafeInteger(n) && n >= 0;

export function activityGraphic(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw Error('Invalid activity report.');
  const { base, tip, totals: rawTotals, bins: rawBins, binSeconds: step, start, first, last, authorRate } = report;
  if (typeof base !== 'string' || typeof tip !== 'string' ||
      !hexRef.test(base) || !hexRef.test(tip))
    throw Error('Invalid commit ID in activity report.');
  if (!rawTotals || typeof rawTotals !== 'object' || Array.isArray(rawTotals))
    throw Error('Invalid activity totals.');
  const t = Object.create(null);
  for (const k of countKeys) {
    if (!Object.hasOwn(rawTotals, k)) throw Error('Invalid activity totals.');
    const v = rawTotals[k];
    if (!isCount(v)) throw Error('Invalid activity totals.');
    t[k] = v;
  }
  if (!Number.isSafeInteger(t.added + t.removed) || !Number.isSafeInteger(lines(t)) ||
      t.bulkLines > t.added + t.removed || t.bulkCommits > t.commits ||
      (t.bulkCommits === 0 && t.bulkLines > 0) ||
      t.added + t.removed !== lines(t) + t.bulkLines)
    throw Error('Invalid activity totals.');
  if (!Array.isArray(rawBins))
    throw Error('Invalid activity bins.');
  const binCount = rawBins.length;
  if (!binCount || binCount > maxBins)
    throw Error('Invalid activity bins.');
  const bins = [];
  const binSum = Object.create(null);
  for (const k of countKeys) binSum[k] = 0;
  for (let i = 0; i < binCount; i++) {
    if (!Object.hasOwn(rawBins, i)) throw Error('Invalid activity bins.');
    const rawBin = rawBins[i];
    if (!rawBin || typeof rawBin !== 'object' || Array.isArray(rawBin))
      throw Error('Invalid activity bins.');
    const b = Object.create(null);
    for (const k of countKeys) {
      if (!Object.hasOwn(rawBin, k)) throw Error('Invalid activity bins.');
      const v = rawBin[k];
      if (!isCount(v)) throw Error('Invalid activity bins.');
      b[k] = v;
    }
    if (!Number.isSafeInteger(b.added + b.removed) || !Number.isSafeInteger(lines(b)) ||
        b.bulkLines > b.added + b.removed || b.bulkCommits > b.commits ||
        (b.bulkCommits === 0 && b.bulkLines > 0) ||
        b.added + b.removed !== lines(b) + b.bulkLines)
      throw Error('Invalid activity bins.');
    for (const k of countKeys) {
      if (!Number.isSafeInteger(binSum[k] + b[k])) throw Error('Invalid activity bins.');
      binSum[k] += b[k];
    }
    bins.push(b);
  }
  if (!countKeys.every(k => binSum[k] === t[k]))
    throw Error('Invalid activity totals.');
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(start) ||
      !Number.isFinite(first) || !Number.isFinite(last) || last < first ||
      Math.abs(first) > maxEpoch || Math.abs(last + step) > maxEpoch ||
      Math.abs(start) > maxEpoch || Math.abs(start + step * bins.length) > maxEpoch)
    throw Error('Invalid activity time range.');
  if (authorRate !== null && (!Number.isFinite(authorRate) || authorRate < 0))
    throw Error('Invalid author rate.');
  const cyan = '#53dace', gold = '#ffc971', white = '#f4f8fd', muted = '#b4c7dc';
  const categories = [['otherLines', 'Code & other', cyan], ['testLines', 'Tests', '#8aaaff'],
    ['docLines', 'Docs', '#d7b3ff']];
  const all = t.added + t.removed;
  const headline = plural(t.commits, 'commit') + (last === first ? '' : ' in ' + elapsed(last - first));
  const title = 'SWG web client   /   ' + headline;
  const stripe = last === first ? 'AUTHORED IN ONE INSTANT' : 'PEAK INTERVAL';
  const unit = step === 3600 ? 'hour' : step < 3600 ? (step / 60) + ' min' :
    step % 86400 ? (step / 3600) + ' h' : step === 86400 ? '24 h' : (step / 86400) + ' days';
  const series = bins.map((b, i) => ({ ...b, tick: start + step * i }));
  const busiest = series.reduce((a, b) => a.commits >= b.commits ? a : b);
  const largest = series.reduce((a, b) => lines(a) >= lines(b) ? a : b);
  const period = b => date(b.tick) + '  ·  ' + clock(b.tick) + ' – ' +
    (date(b.tick) === date(b.tick + step) ? '' : date(b.tick + step) + ' ') + clock(b.tick + step);
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="1680" height="1180" viewBox="0 0 1680 1180" role="img" aria-labelledby="title desc">
<title id="title">${escXml(title)}</title>
<desc id="desc">${escXml(instant(first))} to ${escXml(instant(last))} Eastern. ${escXml(count(all))} added and deleted lines. ${escXml(count(t.bulkLines))} in bulk commits. ${escXml(count(lines(t)))} in all other commits. Bars in author time.</desc>
<defs>
 <linearGradient id="sky"><stop stop-color="#0a1727"/><stop offset="1" stop-color="#143751"/></linearGradient>
 <radialGradient id="sun"><stop stop-color="#fbd49d" stop-opacity=".4"/><stop offset="1" stop-color="#ffc971" stop-opacity="0"/></radialGradient>
 <clipPath id="mast"><rect width="1680" height="211"/></clipPath>
</defs>
<rect width="1680" height="1180" fill="#081320"/>
<g clip-path="url(#mast)">
 <rect width="1680" height="211" fill="url(#sky)"/>
 <path d="M860 310 Q1280 67 1740 238 M912 318 Q1230 51 1770 219 M1000 310 Q1314 96 1760 270" fill="none" stroke="#477388" stroke-width="1.4"/>
 <path d="M906 318 Q1272 30 1770 242" fill="none" stroke="#43cdbb" stroke-width="1.8" opacity=".8"/>
 <circle cx="1190" cy="161" r="42" fill="url(#sun)"/><circle cx="1190" cy="161" r="8" fill="${gold}"/>
 <path d="M75 27l6 16 14 4-14 5-6 16-5-16-15-5 15-4z" fill="${gold}"/>
 <ellipse cx="75" cy="47" rx="26" ry="9" transform="rotate(-26 75 47)" fill="none" stroke="${gold}" stroke-width="2"/>
</g>
<g font-family="Arial, Liberation Sans, sans-serif">`];
  function label(x, y, text, size = 22, color = muted, weight = 400, anchor = 'start', tracking = 0) {
    out.push(`<text x="${escXml(x)}" y="${escXml(y)}" font-size="${escXml(size)}" fill="${escXml(color)}" font-weight="${escXml(weight)}" text-anchor="${escXml(anchor)}" letter-spacing="${escXml(tracking)}">${escXml(text)}</text>`);
  }
  const line = (x1, y1, x2, y2) => out.push(`<path d="M${x1} ${y1}L${x2} ${y2}" stroke="#2b4156" stroke-width="1.5"/>`);
  const block = (x, y, w, h, color) => {
    if (h > 0 && w > 0) out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`);
  };
  const caption = (x, y, s, color = muted) => label(x, y, s, 17, color, 700, 'start', 2.2);
  caption(118, 54, 'SWG WEB CLIENT');
  caption(355, 54, 'DEVELOPMENT ACTIVITY', gold);
  label(65, 129, headline, headline.length > 28 ? 57 : 65, white, 700);
  label(67, 177, instant(first) + '  –  ' + instant(last) + '   ·   Eastern time', 24);
  if (authorRate !== null) {
    label(1608, 89, authorRate.toLocaleString('en-US', { maximumFractionDigits: 2 }), 62, gold, 700, 'end');
    label(1608, 128, 'commits per elapsed hour', 22, white, 600, 'end');
  }
  line(0, 211, 1680, 211);
  line(1210, 249, 1210, 872);
  line(64, 553, 1616, 553);
  const x0 = 147, right = 1160, band = (right - x0) / bins.length;
  const width = Math.min(62, band * 0.68);
  function chart(baseline, volume) {
    const peak = volume ? lines(largest) : busiest.commits;
    const power = 10 ** Math.floor(Math.log10(Math.max(1, peak)));
    const ymax = Math.max(2, Math.ceil(peak / (power / 2)) * (power / 2));
    const scale = 166 / ymax;
    for (const fraction of [0, 0.5, 1]) {
      const y = baseline - fraction * 166;
      line(x0, y, right, y);
      label(x0 - 15, y + 7, compact(fraction * ymax), 19, muted, 400, 'end');
    }
    series.forEach((b, i) => {
      const x = x0 + band * (i + 0.5), y = baseline - scale * b.commits;
      out.push(`<g><title>${escXml(instant(b.tick))} ET · ${escXml(plural(b.commits, 'commit'))} · ${escXml(count(lines(b)))} changes outside bulk commits</title>`);
      if (!volume) {
        block(x - width / 2, y, width, scale * b.commits, b.commits === peak ? gold : cyan);
        if (b.commits && (b.commits < 1000 || b === busiest))
          label(x, y - 9, compact(b.commits), 18, b.commits === peak ? gold : white, 700, 'middle');
      } else {
        let top = baseline;
        for (const [key, , color] of categories) {
          const height = scale * b[key];
          top -= height;
          block(x - width / 2, top, width, height, color);
        }
        if (b === largest && lines(b) > 0)
          label(x, top - 9, count(lines(b)), 18, white, 700, 'middle');
      }
      const stride = Math.ceil((step === 3600 ? 36 : 76) / band);
      const tick = step >= 86400 ? date(b.tick) : step === 3600 ? clock(b.tick).slice(0, 2) : clock(b.tick);
      if (i % stride === 0) label(x, baseline + 28, tick, 18, muted, 400, 'middle');
      out.push('</g>');
    });
    if (step < 86400) {
      for (let i = 0; i < bins.length;) {
        let j = i + 1;
        while (j < bins.length && date(series[j].tick) === date(series[i].tick)) j++;
        const x1 = x0 + i * band, x2 = x0 + j * band;
        if (x2 - x1 > 74) label((x1 + x2) / 2, baseline + 55, date(series[i].tick), 17, muted, 600, 'middle');
        if (i) line(x1, baseline - 176, x1, baseline + 34);
        i = j;
      }
    }
  }
  label(65, 268, 'Commits per ' + unit, 32, white, 700);
  chart(475, false);
  caption(1250, 275, stripe, gold);
  label(1246, 351, count(busiest.commits), 68, gold, 700);
  label(1250, 389, busiest.commits === 1 ? 'commit authored' : 'commits authored', 25, white, 600);
  label(1250, 426, period(busiest), 20);
  label(1250, 466, part(busiest.commits, t.commits) + ' of all commits', 22);
  if (lines(largest)) {
    label(1250, 506, 'Most edits outside bulk commits', 21, white, 600);
    label(1250, 534, period(largest), 20);
  }
  label(65, 611, 'Line changes per ' + unit, 32, white, 700);
  for (const [i, [, title, color]] of categories.entries()) {
    const x = [718, 935, 1060][i];
    block(x, 594, 17, 17, color);
    label(x + 27, 609, title, 20, white);
  }
  label(66, 644, 'Excludes commits with 100,000 or more line changes', 20);
  chart(852, true);
  caption(1250, 614, 'OUTSIDE BULK COMMITS', cyan);
  label(1248, 680, count(lines(t)), lines(t) >= 1e8 ? 41 : 52, white, 700);
  label(1250, 716, 'changes in ' + plural(t.commits - t.bulkCommits, 'commit'), 22);
  for (const [i, [key, title, color]] of categories.entries()) {
    const y = 761 + 46 * i;
    block(1251, y - 16, 17, 17, color);
    label(1282, y, title, 21, white);
    label(1612, y, count(t[key]), 23, white, 600, 'end');
  }
  line(64, 933, 1616, 933);
  label(65, 986, count(all) + ' line changes overall', 31, white, 700);
  label(1615, 986, count(t.added) + ' added   /   ' + count(t.removed) + ' removed', 22, muted, 500, 'end');
  const bulkWidth = all ? Math.max(0, Math.min(1550, 1550 * t.bulkLines / all)) : 0;
  block(65, 1012, bulkWidth, 20, '#7091b1');
  block(65 + bulkWidth, 1012, all ? 1550 - bulkWidth : 0, 20, cyan);
  label(65, 1068, count(t.bulkLines) + ' in ' + plural(t.bulkCommits, 'bulk commit') + '  ·  ' + part(t.bulkLines, all), 22, white, 600);
  label(1615, 1068, count(lines(t)) + ' in all other commits', 22, cyan, 600, 'end');
  label(65, 1125, 'Git author times. First and last intervals can be partial. Additions and deletions include repeated edits. Merge commits and binary lines excluded.', 19);
  label(65, 1156, 'Akilleez-QA/swg-web-client    /    ' + base.slice(0, 7) + '..' + tip.slice(0, 7), 18, muted, 500);
  out.push('</g></svg>');
  return out.join('\n') + '\n';
}
