// The share page: justified grid (tap to view, or choose several to download), full-screen viewer (Back, Esc, ✕ and a
// swipe down all close it; pinch or double-tap to zoom), Save to phone, Live Photos, and the "Add photos" sheet.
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
  check: '<path d="M20 6 9 17l-5-5"/>', live: '<circle cx="12" cy="12" r="3" fill="currentColor"/><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="9.5" stroke-dasharray="1.5 2.6"/>',
};
const icon = (name) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;
  return t.content.firstChild;
};
const url = {
  thumb: (id) => `/share/photo/${key}/${id}/thumbnail`, preview: (id) => `/share/photo/${key}/${id}/preview`, still: (id) => `/share-web/still/${key}/${id}`,
  video: (id) => `/share/video/${key}/${id}`, original: (id) => `/share/photo/${key}/${id}/original`, zip: `/share/${key}/download`,
  motion: (id) => `/share-web/motion/${key}/${id}`,
};
const clock = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const canShare = !!navigator.share;
const shareLink = (href = location.href) => navigator.share({ title: data.title, url: href }).catch(() => {});

/* A short message at the bottom; inside the viewer while it's open, so it shows above it */
let toastEl, toastTimer;
function toast(text, ms = 2600) {
  toastEl ??= $('div', { class: 'toast', role: 'status' });
  (viewer?.open ? viewer : document.body).append(toastEl);
  toastEl.textContent = text; toastEl.hidden = !text;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
}

/* Save to phone: the original goes to the phone's own share sheet, which has Save to Photos, WhatsApp and the rest.
   Phones only allow that sheet right after a tap, so a slow download asks for a second tap. */
const canSaveFiles = data.download && !!navigator.canShare?.({ files: [new File(['x'], 'x.jpg', { type: 'image/jpeg' })] });
const ready = new Map(); // the last file fetched, kept for that second tap
const MAX_HELD = 400 * 1024 * 1024; // ponytail: a bigger file stays a plain download rather than sit in the phone's memory
let saving = false;
async function saveToPhone(it) {
  if (saving) return;
  saving = true;
  try {
    let file = ready.get(it.id);
    if (!file) {
      const r = await fetch(url.original(it.id));
      if (!r.ok || !r.body) throw new Error('fetch');
      const total = +r.headers.get('content-length') || 0;
      if (total > MAX_HELD) { r.body.cancel(); location.href = url.original(it.id); return; }
      const parts = [];
      let got = 0;
      for (const reader = r.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); got += value.length;
        toast(total ? `Getting the original… ${Math.round((got / total) * 100)}%` : 'Getting the original…', 0);
      }
      const name = decodeURIComponent(r.headers.get('content-disposition')?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i)?.[1] ?? '')
        || `${it.id}.${it.video ? 'mp4' : 'jpg'}`;
      file = new File(parts, name, { type: r.headers.get('content-type')?.split(';')[0] || '' });
      ready.clear(); ready.set(it.id, file);
    }
    toast('');
    try {
      await navigator.share({ files: [file] });
      ready.delete(it.id);
    } catch (e) {
      if (e.name === 'NotAllowedError') toast('Ready. Tap Save again.', 6000);
      else if (e.name !== 'AbortError') location.href = url.original(it.id); // this phone won't take the file: download it
    }
  } catch {
    toast('Couldn’t get it. Try again.');
  } finally {
    saving = false;
  }
}

/* Live Photos: the still, with its few seconds of video one tap away */
function addLive(box, it) {
  if (!it.motion) return;
  const btn = $('button', { class: 'live-btn', type: 'button', 'aria-label': 'Play Live Photo' }, icon('live'), 'LIVE');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    let v = box.querySelector('.live-v');
    if (!v) {
      v = $('video', { class: 'live-v', src: url.motion(it.motion), playsinline: true, preload: 'auto' });
      v.addEventListener('ended', () => box.classList.remove('playing'));
      box.append(v);
    }
    v.currentTime = 0;
    box.classList.add('playing');
    v.play().catch(() => box.classList.remove('playing'));
  });
  box.append(btn);
}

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
  const stage = $('div', { class: 'stage', style: `--ratio:${it.ratio}` }, media);
  addLive(stage, it);
  if (canSaveFiles) actions.children[0].after($('button', { class: 'btn btn-glass', type: 'button', onclick: () => saveToPhone(it) }, icon('share'), 'Save to phone'));
  main.append(stage, $('div', { class: 'single-text' }, eyebrow, $('h1', {}, data.title), actions));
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
    const img = $('img', { src: url.thumb(it.id), alt: '', loading: 'lazy', decoding: 'async', draggable: 'false', onload: (e) => e.target.classList.add('in') });
    const t = $('button', { class: 'tile', type: 'button', style: `flex:0 0 ${w.toFixed(1)}px`, 'aria-label': `${it.video ? 'Video' : 'Photo'} ${i + 1} of ${items.length}`,
      'aria-pressed': selecting ? String(chosen.has(it.id)) : null, 'data-id': it.id, 'data-i': i,
      onclick: () => { if (held) { held = false; return; } selecting ? pick(t, it.id) : openViewer(i); } }, img, $('span', { class: 'tick' }, icon('check')),
      it.video ? $('span', { class: 'badge' }, icon('play'), it.duration ? clock(it.duration) : '') : '');
    return t;
  };

  /* Choose several: tap tiles, then Download makes a zip of just those (the old proxy builds it) */
  const chosen = new Set();
  let selecting = false;
  const chosenCount = $('span', { class: 'sel-count' });
  // A plain link, like Download all: a phone's download manager fetches the address again, which a form post can't survive
  const getChosen = $('a', { class: 'btn btn-primary', download: '' }, icon('down'), 'Download');
  const selectBar = $('div', { class: 'select-bar', hidden: true },
    $('button', { class: 'btn btn-glass', type: 'button', onclick: () => setSelecting(false) }, 'Cancel'), chosenCount, getChosen);
  document.body.append(selectBar);
  const counted = () => {
    chosenCount.textContent = chosen.size ? `${chosen.size} chosen` : 'Tap or drag to choose';
    if (chosen.size) getChosen.href = `/share-web/zip/${key}?ids=${items.map((it) => it.id).filter((id) => chosen.has(id)).join(',')}`;
    else getChosen.removeAttribute('href');
    getChosen.toggleAttribute('aria-disabled', !chosen.size);
  };
  function pick(t, id) {
    chosen.has(id) ? chosen.delete(id) : chosen.add(id);
    t.setAttribute('aria-pressed', String(chosen.has(id)));
    counted();
  }
  function setSelecting(on) {
    selecting = on;
    if (!on) chosen.clear();
    document.body.classList.toggle('selecting', on);
    selectBar.hidden = !on;
    main.querySelectorAll('.tile').forEach((t) => (on ? t.setAttribute('aria-pressed', 'false') : t.removeAttribute('aria-pressed')));
    counted();
  }
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && selecting && !viewer?.open) setSelecting(false); });

  /* Press and hold a tile to start choosing, then drag across others; near the top or bottom edge the page scrolls */
  let hold = null, drag = null, held = false; // held: the press was a hold, so its click doesn't also tap the tile
  const tileAt = (el) => { const t = el?.closest?.('.tile'); return t ? Number(t.dataset.i) : -1; };
  const paint = () => { main.querySelectorAll('.tile').forEach((t) => t.setAttribute('aria-pressed', String(chosen.has(t.dataset.id)))); counted(); };
  function dragTo(x, y) {
    drag.x = x; drag.y = y;
    const i = tileAt(document.elementFromPoint(x, y));
    if (i < 0) return;
    // from what was chosen before this drag: dragging back un-does what it passed over
    chosen.clear(); drag.before.forEach((id) => chosen.add(id));
    for (let k = Math.min(drag.from, i); k <= Math.max(drag.from, i); k++) drag.add ? chosen.add(items[k].id) : chosen.delete(items[k].id);
    paint();
  }
  function startDrag(i, x, y) {
    if (!selecting) setSelecting(true);
    drag = { from: i, add: !chosen.has(items[i].id), before: new Set(chosen), x, y };
    held = true;
    navigator.vibrate?.(12);
    dragTo(x, y);
    const edge = () => { // the closer to the edge, the faster it scrolls
      if (!drag) return;
      const zone = 90, v = drag.y < zone ? drag.y - zone : drag.y > innerHeight - zone ? drag.y - (innerHeight - zone) : 0;
      if (v) { scrollBy(0, v / 4); dragTo(drag.x, drag.y); }
      drag.raf = requestAnimationFrame(edge);
    };
    drag.raf = requestAnimationFrame(edge);
  }
  const startHold = (target, x, y) => {
    held = false;
    const i = tileAt(target);
    if (i >= 0) hold = { x, y, timer: setTimeout(() => { hold = null; startDrag(i, x, y); }, 450) };
  };
  const moved = (x, y) => { if (hold && Math.hypot(x - hold.x, y - hold.y) > 10) stop(); }; // it was a scroll, not a hold
  const stop = () => { if (hold) clearTimeout(hold.timer); hold = null; if (drag) cancelAnimationFrame(drag.raf); drag = null; };
  // Touch: once holding, the finger's moves are the page's, not a scroll (they can still be taken, as it hasn't scrolled yet)
  main.addEventListener('touchstart', (e) => { if (e.touches.length === 1) startHold(e.target, e.touches[0].clientX, e.touches[0].clientY); else stop(); }, { passive: true });
  main.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (drag) { e.preventDefault(); dragTo(t.clientX, t.clientY); } else moved(t.clientX, t.clientY);
  }, { passive: false });
  main.addEventListener('touchend', stop);
  main.addEventListener('touchcancel', stop);
  main.addEventListener('contextmenu', (e) => { if (tileAt(e.target) >= 0) e.preventDefault(); }); // a long press isn't a menu here
  // Mouse: the same, holding the button down
  main.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.button === 0) startHold(e.target, e.clientX, e.clientY); });
  addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse') return; if (drag) dragTo(e.clientX, e.clientY); else moved(e.clientX, e.clientY); });
  addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') stop(); });
  if (data.download && items.length > 1) {
    actions.append($('button', { class: 'btn btn-glass', type: 'button', onclick: () => setSelecting(true) }, icon('check'), 'Select'));
    barActions.append($('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Select', onclick: () => setSelecting(true) }, icon('check')));
  }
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
      canSaveFiles ? $('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Save to phone', onclick: () => saveToPhone(items[at]) }, icon('share'))
        : canShare ? $('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Share', onclick: () => shareLink() }, icon('share')) : '', dl),
    prev, next, track);
  viewer.addEventListener('cancel', (e) => { e.preventDefault(); closeViewer(); });
  viewer.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') go(at - 1); if (e.key === 'ArrowRight') go(at + 1); });
  track.addEventListener('click', (e) => { if (!e.target.closest('video') && !gestured) viewer.classList.toggle('chrome-off'); });
  gestures();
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
    : $('img', { src: url.preview(it.id), alt: `Photo ${i + 1}`, draggable: 'false' }));
  addLive(slide, it);
}

/* Viewer gestures. Sideways swipes are the browser's own scrolling; these are the rest: pinch or double-tap to zoom,
   drag to look around a zoomed photo, and drag a photo down (or up) to close. */
const zoom = { s: 1, x: 0, y: 0 };
let gestured = false; // the last touch was a gesture, not a tap: don't toggle the buttons
function setZoom(s, x = 0, y = 0) {
  const img = track.children[at]?.querySelector(':scope > img');
  if (!img) return;
  s = Math.min(4, Math.max(1, s));
  // keep the photo covering the screen: it can't be dragged past its own edges
  const mx = Math.max(0, (img.offsetWidth * s - track.clientWidth) / 2), my = Math.max(0, (img.offsetHeight * s - track.clientHeight) / 2);
  Object.assign(zoom, { s, x: s === 1 ? 0 : Math.min(mx, Math.max(-mx, x)), y: s === 1 ? 0 : Math.min(my, Math.max(-my, y)) });
  img.style.transform = s === 1 ? '' : `translate(${zoom.x}px, ${zoom.y}px) scale(${s})`;
  viewer.classList.toggle('zoomed', s > 1);
}
function gestures() {
  const pts = new Map();
  let from = null, lastTap = { t: 0, x: 0, y: 0 }, closing = false;
  const media = () => track.children[at]?.firstElementChild;
  const centre = () => { const r = track.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const begin = () => {
    const p = [...pts.values()];
    from = { p, s: zoom.s, x: zoom.x, y: zoom.y, d: p.length > 1 ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : 0,
      mid: p.length > 1 ? [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2] : p[0] };
  };
  const settle = (el) => { el.style.transition = 'transform .2s'; el.style.transform = ''; viewer.style.background = '';
    setTimeout(() => { el.style.transition = ''; }, 220); };
  track.addEventListener('pointerdown', (e) => {
    if (e.target.closest('video, button') || (e.pointerType === 'mouse' && e.button !== 0)) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) gestured = false;
    begin();
  });
  track.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    const p = [...pts.values()], img = track.children[at]?.querySelector(':scope > img');
    if (p.length === 2 && from.d && img) { // pinch, around the point between the fingers
      gestured = true;
      const s = from.s * Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) / from.d, [cx, cy] = centre();
      const mid = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2], k = Math.min(4, Math.max(1, s)) / from.s;
      setZoom(s, mid[0] - cx - (from.mid[0] - cx - from.x) * k, mid[1] - cy - (from.mid[1] - cy - from.y) * k);
      return;
    }
    if (p.length !== 1) return;
    const dx = e.clientX - from.p[0][0], dy = e.clientY - from.p[0][1];
    if (Math.hypot(dx, dy) > 8) gestured = true;
    if (zoom.s > 1) { setZoom(zoom.s, from.x + dx, from.y + dy); return; }
    if (!closing && Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.2) closing = true;
    if (closing && media()) {
      media().style.transform = `translateY(${dy}px) scale(${1 - Math.min(Math.abs(dy) / innerHeight, 1) * 0.25})`;
      viewer.style.background = `rgba(0,0,0,${1 - Math.min(Math.abs(dy) / (innerHeight * 0.6), 0.85)})`;
    }
  });
  const end = (e) => {
    if (!pts.has(e.pointerId)) return;
    const [x, y] = pts.get(e.pointerId);
    pts.delete(e.pointerId);
    if (pts.size) { begin(); return; } // one finger lifted from a pinch: carry on with the other
    if (closing) {
      closing = false;
      const dy = y - from.p[0][1];
      if (e.type === 'pointerup' && Math.abs(dy) > 110) { closeViewer(); media() && (media().style.transform = ''); viewer.style.background = ''; }
      else if (media()) settle(media());
      return;
    }
    if (e.type !== 'pointerup' || gestured || e.pointerType === 'mouse') return;
    const now = Date.now(); // double tap: zoom in there, or back out
    if (now - lastTap.t < 300 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30) { toggleZoom(x, y); lastTap.t = 0; gestured = true; }
    else lastTap = { t: now, x, y };
  };
  const toggleZoom = (x, y) => {
    if (zoom.s > 1) return setZoom(1);
    const [cx, cy] = centre();
    setZoom(2.5, -(x - cx) * 1.5, -(y - cy) * 1.5);
  };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  track.addEventListener('dblclick', (e) => { if (!e.target.closest('video, button')) toggleZoom(e.clientX, e.clientY); });
}
function show(i) {
  if (i !== at && zoom.s > 1) setZoom(1);
  at = Math.max(0, Math.min(items.length - 1, i));
  [at - 1, at, at + 1].forEach(fill);
  track.querySelectorAll('video').forEach((v) => { if (v.parentNode !== track.children[at]) { v.pause(); v.parentNode.classList.remove('playing'); } });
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
  if (zoom.s > 1) setZoom(1);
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
