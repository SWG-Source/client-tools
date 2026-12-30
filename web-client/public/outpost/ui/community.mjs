import { compareVersions, stable, validateCollectionExport, validateProject } from '../model.mjs';
import { parseData } from '../parse.mjs';

const groups = { project: 'projects', collection: 'collections', feature: 'features' };
const filters = [
  ['all', 'All'], ['project', 'Mods'], ['collection', 'Collections'], ['feature', 'Galaxy projects']
];
const enabled = ctx => ctx.state.mode === 'catalog' && ctx.state.community === true;
const listingKey = (kind, item) => kind + '/' + item.id;
const count = new Intl.NumberFormat();
const shortCount = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const points = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const plural = (n, name) => `${count.format(n)} ${name}${n === 1 ? '' : 's'}`;
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const invalidReply = 'Community data could not be read. Refresh to try again.';

function listing(ctx, key) {
  const [kind, id] = key.split('/');
  if (!Object.hasOwn(groups, kind) || key !== kind + '/' + id) return;
  const item = ctx.state.catalog[groups[kind]].find(row => row.id === id);
  if (item) return { item, kind };
}

function readState(ctx, snapshot) {
  if (!snapshot || typeof snapshot.token !== 'string' || !snapshot.token ||
      snapshot.windowDays !== 7 || !Number.isFinite(Date.parse(snapshot.generatedAt)) ||
      !snapshot.entries) throw new Error(invalidReply);
  const metrics = ['ratings', 'downloads', 'endorsements', 'referrals'];
  for (const [kind, group] of Object.entries(groups)) {
    for (const item of ctx.state.catalog[group]) {
      const row = snapshot.entries[listingKey(kind, item)];
      if (!row || !validCount(row.score) ||
          metrics.some(name => !validCount(row[name]) || !validCount(row.recent?.[name])) ||
          (row.ratings ? !Number.isFinite(row.average) || row.average < 1 || row.average > 5 : row.average !== null) ||
          ![null, 1, 2, 3, 4, 5].includes(row.mine?.rating) || typeof row.mine?.endorsed !== 'boolean')
        throw new Error(invalidReply);
    }
  }
  ctx.community = snapshot;
}

// Keep writes in order, including the server readback after a download.
// Nothing in this module contacts a community host from a player's gateway.
const queues = new WeakMap();
function enqueue(ctx, operation) {
  const pending = (queues.get(ctx) ?? Promise.resolve()).then(operation);
  queues.set(ctx, pending.catch(() => {}));
  return pending;
}

async function request(ctx, route, data) {
  if (!enabled(ctx)) throw new Error('Open the community catalog to use this action.');
  if (data && !ctx.community) throw new Error('Refresh the community catalog and try again.');
  const response = await fetch('community/' + route, {
    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(route === 'download' ? 30000 : 8000),
    ...(data && {
      method: 'POST', keepalive: data.action === 'refer',
      headers: { 'Content-Type': 'application/json', 'X-Outpost-Token': ctx.community.token },
      body: JSON.stringify(data),
    }),
  }).catch(() => {
    throw new Error(data ? 'Connection interrupted. Refresh the listing to check what was saved.'
      : 'The community catalog isn’t responding. Try again shortly.');
  });
  if (!response.ok) {
    const message = (await response.json().catch(() => null))?.error;
    if (response.status === 403) {
      // Refresh a stale browser session without resubmitting someone's vote.
      if (data) await refresh(ctx).catch(() => {});
      throw new Error('Check that first-party cookies are enabled, then try again.');
    }
    if (response.status === 429) throw new Error('Too many requests. Try again in a minute.');
    throw new Error(typeof message === 'string' ? message : invalidReply);
  }
  return response;
}

async function refresh(ctx) {
  readState(ctx, await (await request(ctx, 'state')).json());
}

export async function initCommunity(ctx) {
  ctx.community = null;
  if (!enabled(ctx)) return;
  ctx.communityLoading = true;
  await enqueue(ctx, () => refresh(ctx)).catch(() => {});
  ctx.communityLoading = false;
  const button = ctx.root.querySelector('[data-social-refresh]');
  if (button) button.disabled = false;
  repaint(ctx);
}

// Local imports have no corresponding public listing. Never send their IDs.
export function hostedLink(ctx, path, label) {
  if (ctx.state.mode !== 'local' || !ctx.state.communityURL) return '';
  let url;
  try { url = new URL(ctx.state.communityURL); } catch { return ''; }
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      url.username || url.password || url.search || url.hash) return '';
  url.hash = path;
  return `<a class="smallbtn" href="${ctx.esc(url.href)}" target="_blank" rel="noopener noreferrer">
    ${ctx.icon('globe')} ${ctx.esc(label)} ${ctx.icon('arrow')}</a>`;
}

const thumb = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <path d="M3 10h4v11H3zM7 11c4-4 4-5 5-9 3 0 4 3 3 7h4c2 0 2.6 1.1 2.2 3l-1.6 7c-.3 1.2-1 2-2.4 2H11l-4-1"/></svg>`;

function totals({ icon, esc, state }, entry, detail, kind, item) {
  const value = n => detail ? count.format(n) : shortCount.format(n);
  const stat = (symbol, number, name, label, style = '') =>
    `<span class="social-stat ${style}" title="${esc(label)}">
      ${symbol}<span class="social-caption">${esc(label)}</span>
      <span aria-hidden="true">${number}${detail ? ` <span>${name}</span>` : ''}</span></span>`;
  const average = entry.ratings ? points.format(entry.average) : '';
  const rating = stat(icon('star'), entry.ratings
    ? `${average}<span>${detail ? ' / 5' : ''} (${value(entry.ratings)})</span>` : 'Unrated', '',
    entry.ratings ? `${average} out of 5 from ${plural(entry.ratings, 'rating')}` : 'No ratings yet',
    entry.ratings ? 'social-score' : 'social-unrated');
  const endorsements = stat(thumb, value(entry.endorsements), entry.endorsements === 1 ? 'endorsement' : 'endorsements',
    plural(entry.endorsements, 'endorsement'), 'social-thumbs');
  const downloads = kind === 'feature' && state.player?.id !== item.id && !entry.downloads ? '' :
    stat(icon('download'), value(entry.downloads), entry.downloads === 1 ? 'download' : 'downloads',
      plural(entry.downloads, 'download'));
  const referrals = kind === 'feature' || (detail && entry.referrals) ? stat(icon('link'), value(entry.referrals),
    entry.referrals === 1 ? 'outbound click' : 'outbound clicks', plural(entry.referrals, 'external link click')) : '';
  return `<div class="social-totals">${rating}${endorsements}${downloads}${referrals}</div>`;
}

function voteControls({ icon }, entry) {
  const { rating, endorsed } = entry.mine;
  const stars = [1, 2, 3, 4, 5].map(star => `<button type="button" data-vote="${star}"
    aria-label="${star} ${star === 1 ? 'star' : 'stars'}" aria-pressed="${star === rating}"
    class="social-star${star <= rating ? ' is-lit' : ''}">${icon('star')}</button>`).join('');
  return `<div class="social-controls">
    <div>
      <div class="pair"><strong>Your rating${rating ? ' · ' + rating + ' / 5' : ''}</strong>
        ${rating ? '<button type="button" data-vote="clear" class="social-clear">Clear rating</button>' : ''}</div>
      <div class="social-stars" role="group" aria-label="Rate from one to five stars">${stars}</div>
    </div>
    <button type="button" class="btn${endorsed ? ' following' : ''}" data-vote="endorse"
      aria-pressed="${endorsed}" aria-label="Endorse" title="${endorsed ? 'Remove endorsement' : 'Recommend this listing'}">
      ${thumb}${endorsed ? 'Endorsed' : 'Endorse'}</button>
  </div>`;
}

export function renderSignals(ctx, kind, item, detail = false) {
  const key = listingKey(kind, item);
  if (!enabled(ctx)) {
    if (!detail || (kind === 'project' && ctx.state.localIds?.includes(item.id)) ||
        (kind === 'collection' && ctx.state.localCollectionIds?.includes(item.id))) return '';
    return hostedLink(ctx, key, 'View hosted listing');
  }
  const entry = ctx.community?.entries[key];
  const attr = `data-social-key="${ctx.esc(key)}"`;
  if (!detail) {
    return entry ? `<div ${attr} class="social-compact">${totals(ctx, entry, false, kind, item)}</div>`
      : `<div ${attr} hidden></div>`;
  }
  const content = entry ? `${totals(ctx, entry, true, kind, item)}
    ${voteControls(ctx, entry)}
    <details>
      <summary>How feedback is counted</summary>
      <p>You can give one rating and one endorsement across all versions of this listing.
        A cookie lets you change or clear them from this browser for up to a year.
        Clearing the cookie leaves your feedback in the totals and removes your access to edit it.</p>
      <p>JAFFM Outpost counts at most one completed ${kind === 'feature' ? 'archive' : 'file'} transfer
        and one outbound click per browser per listing each UTC day.
        These totals can’t tell how many people installed a mod.</p>
    </details>` : ctx.communityLoading ? '<p role="status">Loading community feedback…</p>'
    : `<p>Community ratings are unavailable.</p>
      <button class="smallbtn" type="button" data-vote="retry">Retry</button>`;
  return `<section class="box social-detail" ${attr} data-social-detail>
    <div class="pair full"><h2>Community</h2>
      <a class="lnk" href="#trending">Trending ${ctx.icon('arrow')}</a>
    </div>
    ${content}
    <p class="social-error" role="alert" hidden></p>
  </section>`;
}

// Replace only the feedback widgets. In particular, do not rebuild the
// collection form, which may have unsaved choices or a partly typed name.
function repaint(ctx) {
  const order = ctx.root.querySelector('[data-catalog-order]')?.value;
  if (['downloads','rating','trending','endorsements'].includes(order)) {
    // A direct link can select a community sort before the first counts arrive.
    ctx.render();
    return;
  }
  // A vote or transfer may finish after navigation to Trending. Recalculate
  // rank and recent activity along with totals, leaving the header in place.
  const results = ctx.root.querySelector('[data-social-results]');
  if (results) {
    results.innerHTML = ranking(ctx);
    bindChart(ctx);
    return;
  }
  for (const widget of ctx.root.querySelectorAll('[data-social-key]')) {
    const row = listing(ctx, widget.dataset.socialKey);
    if (!row) continue;
    const detail = widget.hasAttribute('data-social-detail');
    const focused = widget.contains(document.activeElement) && document.activeElement.dataset.vote;
    const open = !!widget.querySelector('details[open]');
    const template = document.createElement('template');
    template.innerHTML = renderSignals(ctx, row.kind, row.item, detail);
    const next = template.content.firstElementChild;
    if (!next) continue;
    widget.replaceWith(next);
    if (open && next.querySelector('details')) next.querySelector('details').open = true;
    if (focused) {
      const controls = [...next.querySelectorAll('[data-vote]')];
      (controls.find(button => button.dataset.vote === focused) || controls[0])?.focus({ preventScroll: true });
    }
  }
}

async function action(ctx, payload) {
  const response = await request(ctx, 'action', payload);
  readState(ctx, await response.json());
  repaint(ctx);
}

async function vote(ctx, button) {
  const widget = button.closest('[data-social-key]');
  if (!widget || widget.getAttribute('aria-busy') === 'true') return;
  const key = widget.dataset.socialKey;
  const choice = button.dataset.vote;
  const mine = ctx.community?.entries[key]?.mine;
  if (choice !== 'retry' && !mine) return;
  const error = widget.querySelector('.social-error');
  error.hidden = true;
  widget.setAttribute('aria-busy', 'true');
  try {
    if (choice === 'retry') {
      await enqueue(ctx, () => refresh(ctx));
      repaint(ctx);
      return;
    }
    const endorse = choice === 'endorse';
    const value = endorse ? !mine.endorsed : choice === 'clear' ? null : Number(choice);
    if (!endorse && value === mine.rating) return;
    await enqueue(ctx, () => action(ctx, { key, action: endorse ? 'endorse' : 'rate', value }));
    ctx.notify(endorse ? value ? 'Endorsed' : 'Endorsement removed' :
      value ? `Your rating · ${value} out of 5` : 'Rating removed');
  } catch (reason) {
    if (widget.isConnected) {
      error.textContent = reason.message;
      error.hidden = false;
    } else ctx.notify(reason.message);
  } finally {
    widget.removeAttribute('aria-busy');
  }
}

export async function trackReferral(ctx, key) {
  if (!enabled(ctx) || !listing(ctx, key)) return;
  // Never block an outbound link if the aggregate count cannot be updated.
  await enqueue(ctx, () => ctx.community && action(ctx, { key, action: 'refer' })).catch(() => {});
}

const bound = new WeakSet();
export function bindCommunity(ctx) {
  if (bound.has(ctx.root)) return;
  bound.add(ctx.root);
  function onClick(event) {
    if (event.defaultPrevented || !enabled(ctx)) return;
    const button = event.target.closest('button[data-vote]');
    if (button && event.button === 0) return void vote(ctx, button);
    if (!event.isTrusted || event.button > 1) return;
    const link = event.target.closest('a[data-community-referral]');
    if (link && link.protocol === 'https:' && link.origin !== location.origin)
      void trackReferral(ctx, link.dataset.communityReferral);
  }
  ctx.root.addEventListener('click', onClick);
  ctx.root.addEventListener('auxclick', onClick);
}

// Ensure the attachment describes the exact listing and choices on screen.
function verifyDownload(ctx, key, selection, data) {
  const row = listing(ctx, key);
  if (row?.kind === 'project') {
    validateProject(data);
    const { version } = selection;
    const releases = row.item.releases.filter(r => compareVersions(r.manifest.version, version) <= 0);
    if (releases.some(r => r.manifest.version === version) && stable(data) === stable({ ...row.item, releases }))
      return `${row.item.id}-${version}.project.json`;
  } else if (row?.kind === 'collection') {
    validateCollectionExport(data, ctx.state.catalog);
    if (stable(data.collection) === stable(row.item) && data.revision === selection.revision &&
        stable(data.choices) === stable(selection.choices)) return `${row.item.id}.r${selection.revision}.json`;
  }
  throw new Error('The catalog changed. Reload the listing to review the file.');
}

const maxJson = 2 * 1024 * 1024;
const utf8 = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const fileError = 'This file differs from the catalog release. Reload the listing and check with your galaxy operator.';

// Limit the decoded body too. A proxy may omit Content-Length or compress an attachment.
async function attachment(response, type, limit, exact) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error(fileError);
  try {
    const length = response.headers.get('content-length');
    const encoded = response.headers.get('content-encoding');
    const declared = length && (!encoded || encoded === 'identity') ? Number(length) : undefined;
    if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0].trim() !== type ||
        (declared !== undefined && (!validCount(declared) || declared === 0 || declared > limit)) ||
        (exact !== undefined && declared !== undefined && declared !== exact)) throw new Error(fileError);
    const buffer = new Uint8Array(exact ?? declared ?? limit);
    let used = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > buffer.length - used) throw new Error(fileError);
      buffer.set(value, used);
      used += value.byteLength;
    }
    if (!used || used !== (exact ?? declared ?? used)) throw new Error(fileError);
    return buffer.subarray(0, used);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function saveAttachment(ctx, name, type, bytes, counted = true) {
  const href = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.download = name;
  a.href = href;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
  if (!counted) return;
  // The host counts delivered responses. A save dialog can still be dismissed.
  try {
    await refresh(ctx);
    repaint(ctx);
  } catch {
    ctx.notify('Download sent. Refresh the catalog to see updated counts.');
  }
}

export async function downloadListing(ctx, key, selection) {
  const choice = structuredClone(selection);
  await enqueue(ctx, async () => {
    if (!ctx.community) await refresh(ctx);
    const response = await request(ctx, 'download', { key, ...choice });
    const bytes = await attachment(response, 'application/json', maxJson);
    const name = verifyDownload(ctx, key, choice, parseData(utf8(bytes)));
    await saveAttachment(ctx, name, 'application/json', bytes);
  });
}

// Player releases are distinct from the public launcher's patch and from the
// operator's private files. Save a checked copy and never mount it automatically.
const playerFiles = {
  archive: ['razor-crest-pob.tre', 'application/octet-stream', 129 * 1024 * 1024],
  descriptor: ['client.json', 'application/json', maxJson],
  license: ['LICENSE', 'text/plain', 64 * 1024],
  notice: ['NOTICE.txt', 'text/plain', 64 * 1024],
  readme: ['README.txt', 'text/plain', 64 * 1024],
};

export async function downloadPlayer(ctx, part) {
  const player = ctx.state.player;
  if (!enabled(ctx) || !player || !Object.hasOwn(playerFiles, part) ||
      !listing(ctx, 'feature/' + player.id)) throw new Error('Choose a hosted galaxy file.');
  const [name, type, limit] = playerFiles[part];
  const archive = part === 'archive';
  const descriptor = part === 'descriptor';
  const exact = archive ? player.archive.bytes : descriptor ? player.descriptorBytes : undefined;
  const expected = archive ? player.archive.sha256 : player.descriptorSha256;
  if (player.archive.name !== playerFiles.archive[0] || (archive && !exact) ||
      (exact !== undefined && (!validCount(exact) || !exact || exact > limit)) ||
      ((archive || descriptor) && !/^[a-f0-9]{64}$/.test(expected))) throw new Error(fileError);
  await enqueue(ctx, async () => {
    if (!ctx.community) await refresh(ctx);
    const response = await request(ctx, 'download', { key: 'feature/' + player.id, version: player.version, part });
    const bytes = await attachment(response, type, limit, exact);
    if (archive || descriptor) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      if (Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') !== expected)
        throw new Error(fileError);
    }
    if (descriptor) {
      const data = parseData(utf8(bytes));
      if (data?.format !== 'outpost.client/1' ||
          ['id', 'galaxy', 'version', 'credit', 'kit'].some(field => data[field] !== player[field]) ||
          stable(data.archive) !== stable(player.archive)) throw new Error(fileError);
    } else if (!archive) {
      const text = utf8(bytes);
      if (!text.trim() || text.includes('\0')) throw new Error(fileError);
    }
    await saveAttachment(ctx, name, type, bytes, archive);
  });
}

const pageSize = 24;

function ranked(ctx, filter) {
  const rows = [];
  for (const [kind, group] of Object.entries(groups)) {
    if (filter !== 'all' && filter !== kind) continue;
    for (const item of ctx.state.catalog[group]) {
      const key = listingKey(kind, item);
      const entry = ctx.community.entries[key];
      if (entry?.score > 0) rows.push({ kind, item, entry, key });
    }
  }
  return rows.sort((a, b) => b.entry.score - a.entry.score || b.entry.downloads - a.entry.downloads ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function rankCard(ctx, row, rank) {
  const { recent, score } = row.entry;
  const breakdown = [plural(recent.downloads, 'download'), plural(recent.endorsements, 'endorsement'),
    plural(recent.ratings, 'rating')].join(' · ');
  return `<li>
    <div class="social-rank">
      <strong>#${rank}</strong>
      <span>${ctx.esc(plural(score, 'point'))}</span>
    </div>
    ${ctx.card(row.kind, row.item)}
    <div class="social-recent"><span>7 days</span> ${ctx.esc(breakdown)}</div>
  </li>`;
}

function ranking(ctx) {
  const { icon, esc, link, community } = ctx;
  if (ctx.communityLoading) return '<p role="status">Loading rankings…</p>';
  if (!community) return '<p class="callout attn">Community data is unavailable. Refresh to try again.</p>';
  const [, section, number] = ctx.route.split('/');
  const filter = filters.some(([id]) => id === section) ? section : 'all';
  const rows = ranked(ctx, filter);
  const pages = Math.ceil(rows.length / pageSize);
  const page = Math.max(1, Math.min(pages, /^\d+$/.test(number) ? Number(number) : 1));
  const from = (page - 1) * pageSize;
  const path = 'trending/' + filter + '/';
  const display = new Date(community.generatedAt).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  });
  return `<div class="pair">
    <nav class="filters" aria-label="Filter trending listings">
      ${filters.map(([id, title]) => `<a class="chip${id === filter ? ' on' : ''}"
        ${id === filter ? 'aria-current="page"' : ''} href="#trending/${id}">${title}</a>`).join('')}
    </nav>
    <small>Updated <time datetime="${esc(community.generatedAt)}">${esc(display)}</time></small>
  </div>
  ${rows.length ? `<ol class="cards three social-chart" start="${from + 1}">
    ${rows.slice(from, from + pageSize).map((row, index) => rankCard(ctx, row, from + index + 1)).join('')}
  </ol>` : `<div class="box topGap social-empty">
    <div class="eyebrow">${icon('spark')} Past 7 days</div>
    <h2>${filter === 'all' ? 'Nothing is trending yet' : 'No recent activity in this category'}</h2>
    <p>Listings appear here when visitors download, rate or endorse them. Open a listing to share your own feedback.</p>
    <div class="actions">${link('discover', 'Browse the catalog', 'btn primary')}
    ${filter === 'all' ? '' : link('trending', 'Show all categories')}</div>
  </div>`}
  ${pages > 1 ? `<nav class="row topGap" aria-label="Ranking pages">
    ${page > 1 ? link(path + (page - 1), 'Previous') : ''}
    <span class="small">Page ${page} of ${pages}</span>
    ${page < pages ? link(path + (page + 1), 'Next') : ''}
  </nav>` : ''}`;
}

export function renderTrending(ctx) {
  const { icon, link } = ctx;
  const on = enabled(ctx);
  const community = hostedLink(ctx, 'trending', 'Open the hosted catalog');
  const intro = on ? 'See which mods, collections and galaxy projects are getting attention over the past seven days.'
    : 'Rankings come from the hosted community catalog. Your game activity and local profiles stay private.';
  return `<div class="social-trending">
    <header class="lead">
      <div class="eyebrow">${icon('spark')} Community</div>
      <div class="pair full">
        <h1>Trending</h1>
        ${on ? `<button class="btn" type="button" data-social-refresh ${ctx.communityLoading ? 'disabled' : ''}>${icon('refresh')} Refresh</button>` : ''}
      </div>
      <p>${intro}</p>
      ${on ? `<details>
        <summary>How rankings work</summary>
        <p>Over seven UTC days including today, each download adds one point, each rating adds two,
          and each endorsement adds three. We count a download once per browser per listing each day.
          Outbound clicks are counted separately and earn no points.</p>
        <p>Ratings and endorsements count only while active, on the date you first gave them.
          Changing a rating leaves that date intact. Ties go to the listing with more total downloads,
          then to the first listing by type and ID. Card totals cover all time.</p>
      </details>` : ''}
      <p class="social-error" role="alert" hidden></p>
    </header>
    ${on ? `<div data-social-results>${ranking(ctx)}</div>`
      : `<div class="box social-empty">
        <h2>${community ? 'Check your catalog site for rankings' : 'This catalog has no community rankings'}</h2>
        ${community || link('guides/Hosting', 'Read the hosting guide')}
        ${link('discover', 'Browse mods', 'lnk')}
      </div>`}
  </div>`;
}

function bindChart(ctx) {
  // Catalog cards render signals too. Load their optional picture helper
  // only when the current chart includes paintings.
  const chart = ctx.root.querySelector('.social-chart');
  if (chart?.querySelector('[data-painting-project]')) {
    void import('./catalog.mjs').then(({ bindPaintingThumbnails }) => {
      if (chart.isConnected) bindPaintingThumbnails(ctx, chart);
    });
  }
}

export function bindTrending(ctx) {
  bindChart(ctx);
  const button = ctx.root.querySelector('[data-social-refresh]');
  if (!button) return;
  const error = ctx.root.querySelector('.social-error');
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    error.hidden = true;
    try {
      await enqueue(ctx, () => refresh(ctx));
      repaint(ctx);
      if (!button.isConnected) return;
      button.disabled = false;
      if (document.activeElement === document.body) button.focus({ preventScroll: true });
      ctx.notify('Rankings refreshed');
    } catch (reason) {
      button.disabled = false;
      error.textContent = reason.message;
      error.hidden = false;
    }
  });
}
