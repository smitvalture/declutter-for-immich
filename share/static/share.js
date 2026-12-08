// The share page: justified grid, full-screen viewer (Back, Esc and ✕ all close it) and the "Add photos" sheet.
const data = JSON.parse(document.getElementById('share-data').textContent);
const { key, items } = data;
const $ = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'style') el.style.cssText = v; // the page's CSP refuses style attributes, not the style object
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids);
  return el;
};
const ICON = {
  x: '<path d="M18 6 6 18M6 6l12 12"/>', down: '<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14"/>',
  share: '<path d="M12 15V4m0 0L8 8m4-4 4 4M6 12v6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>', left: '<path d="m15 18-6-6 6-6"/>', right: '<path d="m9 18 6-6-6-6"/>',
  up: '<path d="M7 16a4 4 0 0 1-.9-7.9A5.5 5.5 0 0 1 16.8 7 4.5 4.5 0 0 1 17 16M12 12v9m0-9-3 3m3-3 3 3"/>',
};
const icon = (name) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;
  return t.content.firstChild;
};
const url = {
  thumb: (id) => `/share/photo/${key}/${id}/thumbnail`, preview: (id) => `/share/photo/${key}/${id}/preview`, still: (id) => `/share-web/still/${key}/${id}`,
  video: (id) => `/share/video/${key}/${id}`, original: (id) => `/share/photo/${key}/${id}/original`, zip: `/share/${key}/download`,
};
const clock = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const canShare = !!navigator.share;
const shareLink = (href = location.href) => navigator.share({ title: data.title, url: href }).catch(() => {});

/* Buttons in the cover and the top bar */
const actions = document.getElementById('actions'), barActions = document.getElementById('bar-actions');
if (data.download) {
  const href = data.single ? url.original(items[0].id) : url.zip;
  actions.append($('a', { class: 'btn btn-primary', href, download: '' }, icon('down'), data.single ? 'Download' : 'Download all'));
  barActions.append($('a', { class: 'icon-btn', href, download: '', 'aria-label': data.single ? 'Download' : 'Download all' }, icon('down')));
}
if (canShare) {
  actions.append($('button', { class: 'btn btn-glass', type: 'button', onclick: () => shareLink() }, icon('share'), 'Share'));
  barActions.append($('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Share', onclick: () => shareLink() }, icon('share')));
}

/* One item: shown in the page */
const main = document.getElementById('main');
if (data.single) {
  const it = items[0];
  const media = it.video
    ? $('video', { src: url.video(it.id), poster: url.still(it.id), controls: true, playsinline: true, preload: 'metadata' })
    : $('img', { src: url.preview(it.id), alt: data.title });
  const eyebrow = document.querySelector('.eyebrow').cloneNode(true);
  main.append($('div', { class: 'stage', style: `--ratio:${it.ratio}` }, media), $('div', { class: 'single-text' }, eyebrow, $('h1', {}, data.title), actions));
} else {
  /* Grid: fill each row to the width; the last row keeps the target height */
  const layout = () => {
    const W = main.clientWidth - (innerWidth >= 700 ? 40 : 0), gap = 3, target = innerWidth < 500 ? 118 : innerWidth < 900 ? 170 : 220;
    main.replaceChildren();
    let row = [], sum = 0;
    const flush = (last) => {
      const h = last ? Math.min(target, (W - gap * (row.length - 1)) / sum) : (W - gap * (row.length - 1)) / sum;
      main.append($('div', { class: 'row', style: `height:${h.toFixed(1)}px` }, ...row.map(({ it, i }) => tile(it, i, it.ratio * h))));
      row = []; sum = 0;
    };
    items.forEach((it, i) => {
      const r = Math.min(Math.max(it.ratio, 0.5), 2.4); // ponytail: clamp panoramas and tall screenshots so rows stay sane
      row.push({ it: { ...it, ratio: r }, i }); sum += r;
      if ((W - gap * (row.length - 1)) / sum < target) flush(false);
    });
    if (row.length) flush(true);
  };
  const tile = (it, i, w) => {
    const img = $('img', { src: url.thumb(it.id), alt: '', loading: 'lazy', decoding: 'async', onload: (e) => e.target.classList.add('in') });
    return $('button', { class: 'tile', type: 'button', style: `flex:0 0 ${w.toFixed(1)}px`, 'aria-label': `${it.video ? 'Video' : 'Photo'} ${i + 1} of ${items.length}`,
      onclick: () => openViewer(i) }, img, it.video ? $('span', { class: 'badge' }, icon('play'), it.duration ? clock(it.duration) : '') : '');
  };
  layout();
  let w = innerWidth;
  addEventListener('resize', () => { if (Math.abs(innerWidth - w) > 20) { w = innerWidth; layout(); } });
}

/* Top bar turns solid once the cover scrolls away */
const bar = document.getElementById('bar');
if (!data.single) new IntersectionObserver(([e]) => bar.classList.toggle('solid', !e.isIntersecting), { rootMargin: '-80px 0px 0px' })
  .observe(document.querySelector('.hero-text h1'));

if (data.expiresAt) document.querySelector('.foot').textContent =
  `Link works until ${new Date(data.expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`;

/* Viewer: a swipeable strip; Back, Esc and ✕ close it, so it can never get stuck open */
let viewer, track, count, dl, at = 0, pushed = false;
function buildViewer() {
  track = $('div', { class: 'track' }, ...items.map((it) => $('div', { class: 'slide', 'data-id': it.id })));
  count = $('span', { class: 'v-count', 'aria-live': 'polite' });
  dl = data.download ? $('a', { class: 'icon-btn', download: '', 'aria-label': 'Download' }, icon('down')) : '';
  const prev = $('button', { class: 'v-nav v-prev', type: 'button', 'aria-label': 'Previous', onclick: () => go(at - 1) }, icon('left'));
  const next = $('button', { class: 'v-nav v-next', type: 'button', 'aria-label': 'Next', onclick: () => go(at + 1) }, icon('right'));
  viewer = $('dialog', { class: 'viewer', 'aria-label': data.title },
    $('div', { class: 'v-top' },
      $('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: closeViewer }, icon('x')), count,
      canShare ? $('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Share', onclick: () => shareLink() }, icon('share')) : '', dl),
    prev, next, track);
  viewer.addEventListener('cancel', (e) => { e.preventDefault(); closeViewer(); });
  viewer.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') go(at - 1); if (e.key === 'ArrowRight') go(at + 1); });
  track.addEventListener('click', (e) => { if (!e.target.closest('video')) viewer.classList.toggle('chrome-off'); });
  let t;
  track.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(() => show(Math.round(track.scrollLeft / track.clientWidth)), 80); });
  viewer.prevBtn = prev; viewer.nextBtn = next;
  document.body.append(viewer);
}
function fill(i) {
  const slide = track.children[i], it = items[i];
  if (!slide || slide.firstChild) return;
  slide.append(it.video
    ? $('video', { src: url.video(it.id), poster: url.still(it.id), controls: true, playsinline: true, preload: 'metadata' })
    : $('img', { src: url.preview(it.id), alt: `Photo ${i + 1}` }));
}
function show(i) {
  at = Math.max(0, Math.min(items.length - 1, i));
  [at - 1, at, at + 1].forEach(fill);
  track.querySelectorAll('video').forEach((v) => { if (v.parentNode !== track.children[at]) v.pause(); });
  count.textContent = `${at + 1} of ${items.length}`;
  if (dl) dl.href = url.original(items[at].id);
  viewer.prevBtn.hidden = at === 0; viewer.nextBtn.hidden = at === items.length - 1;
  history.replaceState(history.state, '', `#${items[at].id}`);
}
function go(i) { if (i >= 0 && i < items.length) track.scrollTo({ left: i * track.clientWidth, behavior: 'smooth' }); }
function openViewer(i) {
  if (!viewer) buildViewer();
  viewer.showModal();
  track.scrollLeft = i * track.clientWidth;
  show(i);
  if (!pushed) { history.pushState({ viewer: true }, '', `#${items[i].id}`); pushed = true; }
}
function closeViewer() {
  if (!viewer?.open) return;
  if (pushed) { history.back(); return; } // popstate below does the closing
  hideViewer();
}
function hideViewer() {
  track.querySelectorAll('video').forEach((v) => v.pause());
  viewer.close();
  history.replaceState(null, '', location.pathname + location.search);
  document.querySelectorAll('.tile')[at]?.focus({ preventScroll: false });
}
addEventListener('popstate', () => { pushed = false; if (viewer?.open) hideViewer(); });
if (!data.single) {
  const start = items.findIndex((it) => `#${it.id}` === location.hash);
  if (start >= 0) { history.replaceState(null, '', location.pathname); openViewer(start); }
}

/* Add photos: the sheet sends files to the upload service, in 50 MB pieces for big ones */
if (data.uploadUrl) fetch('/upload/healthcheck').then((r) => r.text()).then((t) => { if (t.trim() === 'upload-ok') addUpload(); }).catch(() => {});
function addUpload() {
  const NAME_KEY = 'ipp-uploader-name', CHUNK = 50 * 1024 * 1024, ATTEMPTS = 4;
  const name = $('input', { type: 'text', autocomplete: 'name', placeholder: 'So they know who sent them', maxlength: '60' });
  try { name.value = localStorage.getItem(NAME_KEY) || ''; } catch {}
  name.addEventListener('change', () => { try { localStorage.setItem(NAME_KEY, name.value.trim()); } catch {} });
  const input = $('input', { type: 'file', multiple: true, accept: 'image/*,video/*' });
  const list = $('ul', { class: 'list' });
  const note = $('p', {}, 'Your photos and videos go straight into this album. They show up here after a minute.');
  const sheet = $('dialog', { class: 'sheet', 'aria-label': 'Add photos' },
    $('div', { class: 'sheet-head' }, $('h2', {}, 'Add photos'),
      $('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => sheet.close() }, icon('x'))),
    $('div', { class: 'sheet-body' }, note, $('label', { class: 'field' }, 'Your name (optional)', name),
      $('label', { class: 'pick' }, icon('up'), $('strong', {}, 'Choose photos & videos'), $('span', {}, 'Pick as many as you like'), input), list));
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); }); // tap outside closes
  document.body.append(sheet);
  const open = () => sheet.showModal();
  actions.append($('button', { class: 'btn btn-glass', type: 'button', onclick: open }, icon('plus'), 'Add photos'));
  barActions.prepend($('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Add photos', onclick: open }, icon('plus')));
  const pill = $('button', { class: 'btn btn-primary pill', type: 'button', hidden: true, onclick: open });
  document.body.append(pill);

  const queue = [], rows = [];
  let running = 0;
  const update = () => {
    const done = rows.filter((r) => r.final).length, left = rows.length - done;
    pill.hidden = left === 0 || sheet.open;
    pill.textContent = `Sending ${done + 1} of ${rows.length}…`;
    if (rows.length && left === 0) note.textContent = 'All sent. Thank you! They show up here after a minute.';
  };
  sheet.addEventListener('close', update);
  input.addEventListener('change', () => {
    for (const file of input.files) {
      const state = $('span', { class: 'state' }, 'Waiting'), bar = $('i');
      const row = { file, state, bar, final: false };
      list.append($('li', {}, $('span', { class: 'name' }, file.name), state, $('span', { class: 'meter' }, bar)));
      rows.push(row); queue.push(row);
    }
    input.value = '';
    pump(); update();
  });
  const pump = () => { while (running < 2 && queue.length) { running++; send(queue.shift()).finally(() => { running--; update(); pump(); }); } };
  const set = (row, text, cls = '', pct) => { row.state.textContent = text; row.state.className = `state ${cls}`; if (pct != null) row.bar.style.width = `${pct}%`; };

  /** One request with progress; resolves { status, body, retryAfter } (status 0 = network error). */
  const xhr = (method, href, body, type, onProgress) => new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open(method, href);
    x.setRequestHeader('Content-Type', type);
    if (onProgress) x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded);
    x.onload = () => { let b; try { b = JSON.parse(x.responseText); } catch {} resolve({ status: x.status, body: b, retryAfter: +x.getResponseHeader('Retry-After') || 0 }); };
    x.onerror = () => resolve({ status: 0 });
    x.send(body);
  });
  const retrying = async (row, fn) => {
    for (let n = 1; ; n++) {
      const r = await fn();
      if ((r.status >= 200 && r.status < 300) || r.status === 409) return r;
      const again = r.status === 0 || r.status === 429 || r.status >= 500;
      if (!again || n >= ATTEMPTS) throw new Error(r.body?.error || (r.status === 413 ? 'Too large' : 'Couldn’t send'));
      const wait = r.retryAfter ? r.retryAfter * 1000 : 1500 * 2 ** (n - 1);
      set(row, 'Retrying…');
      await new Promise((ok) => setTimeout(ok, wait));
    }
  };
  async function send(row) {
    const { file } = row, t = new Date(file.lastModified || Date.now()).toISOString();
    const q = new URLSearchParams({ filename: file.name, fileCreatedAt: t, fileModifiedAt: t });
    if (name.value.trim()) q.set('uploader', name.value.trim());
    const type = file.type || 'application/octet-stream';
    const pct = (n) => Math.min(100, Math.round((n / (file.size || 1)) * 100));
    set(row, '0%', '', 0);
    let id, finished = false;
    try {
      let reply;
      if (file.size <= CHUNK) {
        reply = await retrying(row, () => xhr('POST', `${data.uploadUrl}?${q}`, file, type, (n) => set(row, `${pct(n)}%`, '', pct(n))));
      } else {
        q.set('size', String(file.size));
        const start = await retrying(row, () => xhr('POST', `${data.uploadUrl}/start?${q}`, null, type));
        id = start.body?.id;
        const size = start.body?.chunkSize;
        if (typeof id !== 'string' || !(size > 0)) throw new Error('Couldn’t send');
        for (let offset = 0; ;) {
          const from = offset;
          reply = await retrying(row, () => xhr('PUT', `${data.uploadUrl}/${encodeURIComponent(id)}?offset=${from}`, file.slice(from, from + size),
            'application/octet-stream', (n) => set(row, `${pct(from + n)}%`, '', pct(from + n))));
          if (reply.body?.status) break;
          if (typeof reply.body?.offset !== 'number') throw new Error('Couldn’t send');
          offset = reply.body.offset;
        }
      }
      finished = true;
      set(row, reply.body?.status === 'duplicate' ? 'Already here' : 'Sent ✓', 'ok', 100);
    } catch (e) {
      set(row, e.message, 'err');
    } finally {
      row.final = true;
      if (id && !finished) fetch(`${data.uploadUrl}/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    }
  }
}
