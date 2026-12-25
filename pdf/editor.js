// PDF editor: opened on demand by the main page. Pages keep their own content, edits are laid over them.
const here = (file) => new URL(file, import.meta.url).href;

const STYLE = `
  .pdf-stage { position: relative; background: #1b1b1b; }
  .pdf-stage canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; }
  .pdf-start { position: relative; display: flex; flex-direction: column; gap: 10px; width: min(280px, 80%); text-align: center; }
  .pdf-start .text-btn { min-height: 46px; font-size: 15px; }
  .pdf-nav { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); display: flex; align-items: center; gap: 4px; padding: 2px; border-radius: 20px; background: rgba(0,0,0,0.7); font-size: 13px; }
  .pdf-nav button { width: 38px; height: 34px; border: 0; background: none; color: #fff; font-size: 20px; }
  .pdf-nav button:disabled { opacity: 0.3; }
  .pdf-bottom { display: flex; flex-direction: column; gap: 6px; padding: 8px; }
  .pdf-tools .text-btn { min-height: 38px; }
  .pdf-hint { font-size: 12px; color: var(--muted); }
  .pdf-pages { position: absolute; inset: 0; overflow-y: auto; padding: 12px; display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 12px; align-content: start; background: #111; }
  .pdf-pages button { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 6px; border: 2px solid transparent; border-radius: 8px; background: none; color: var(--muted); font: inherit; font-size: 12px; }
  .pdf-pages button.on { border-color: var(--info); color: var(--text); }
  .pdf-pages canvas { position: static; width: 100%; height: auto; touch-action: auto; }
  #pdf [hidden] { display: none; }
  #pdfTextBox { z-index: 50; }
`;

const LAYOUT = `
  <div class="player-top">
    <button class="text-btn" data-do="close">← Назад</button>
    <span class="player-name"></span>
    <button class="text-btn" data-do="undo" aria-label="Отменить">↶</button>
    <button class="text-btn" data-do="redo" aria-label="Повторить">↷</button>
    <button class="text-btn primary" data-do="save">Сохранить</button>
  </div>
  <div class="player-stage pdf-stage">
    <canvas></canvas>
    <div class="pdf-start">
      <button class="text-btn primary" data-do="open">Открыть PDF</button>
      <button class="text-btn" data-do="fromPicture">Сделать PDF из картинок</button>
      <button class="text-btn" data-do="blank">Пустой лист</button>
    </div>
    <div class="pdf-pages" hidden></div>
    <div class="pdf-nav"><button data-do="prev" aria-label="Прошлая страница">‹</button><span></span><button data-do="next" aria-label="Следующая страница">›</button></div>
  </div>
  <div class="pdf-bottom">
    <div class="draw-row pdf-options"></div>
    <div class="draw-row pdf-tools"></div>
  </div>
  <input type="file" accept="application/pdf,.pdf" data-file="pdf" hidden>
  <input type="file" accept="image/*" multiple data-file="picture" hidden>
`;

const TEXT_BOX = `
  <div class="modal">
    <div class="modal-head"><h2 class="modal-title">Текст</h2></div>
    <textarea rows="3" aria-label="Текст" style="width:100%;box-sizing:border-box;background:transparent;color:inherit;border:1px solid var(--border);border-radius:8px;padding:8px 10px;font:inherit;font-size:16px;resize:vertical;"></textarea>
    <span class="pdf-hint"></span>
    <div style="display:flex;gap:8px;justify-content:flex-end;">
      <button class="text-btn">Отмена</button>
      <button class="text-btn primary">Готово</button>
    </div>
  </div>
`;

const TOOLS = [['hand', '✋ Двигать'], ['edit', '✏ Править текст'], ['text', '🔤 Текст'], ['pen', '🖊 Ручка'], ['marker', '🖍 Маркер'], ['cover', '⬜ Замазать'], ['image', '🖼 Картинка'], ['pages', '📄 Страницы']];
const COLORS = ['#000000', '#ffffff', '#1d4ed8', '#dc2626', '#16a34a', '#f97316', '#a855f7'];
const MARKERS = ['#ffe600', '#7dff5a', '#ff8ad8', '#5ad7ff', '#ffb03a'];
const FAMILY = { sans: 'Arial, Helvetica, sans-serif', serif: '"Times New Roman", Times, serif', mono: '"Courier New", monospace' };
const A4 = [595, 842];
const LINE = 1.2;

let libs = null;
/** pdf.js draws pages and reads their text, pdf-lib writes the file. */
function loadLibs() {
  libs = libs || Promise.all([import('./pdf.min.mjs'), import('./pdf-lib.esm.min.js')]).then(([view, write]) => {
    view.GlobalWorkerOptions.workerSrc = here('pdf.worker.min.mjs');
    return { view, write };
  });
  libs.catch(() => { libs = null; });
  return libs;
}

function newCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

const measure = newCanvas(1, 1).getContext('2d');
const fontOf = (item) => `${item.bold ? 'bold ' : ''}${item.italic ? 'italic ' : ''}${item.size}px ${FAMILY[item.family]}`;

/** Text knows its size from the letters; the middle stays or, for a line of the document, its left edge. */
function sized(item, keepLeft) {
  measure.font = fontOf(item);
  const lines = item.text.split('\n'), w = Math.max(4, ...lines.map(l => measure.measureText(l).width)) * item.stretch, h = lines.length * item.size * LINE;
  if (!keepLeft || item.w === undefined) return { ...item, w, h };
  const dx = (w - item.w) / 2, dy = (h - item.h) / 2, c = Math.cos(item.angle), s = Math.sin(item.angle);
  return { ...item, w, h, x: item.x + dx * c - dy * s, y: item.y + dx * s + dy * c };
}

function drawItem(ctx, item) {
  ctx.save();
  if (item.type === 'stroke') {
    ctx.globalAlpha = item.marker ? 0.4 : 1;
    ctx.strokeStyle = ctx.fillStyle = item.color;
    ctx.lineWidth = item.size;
    ctx.lineCap = item.marker ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    const p = item.points;
    ctx.beginPath();
    if (p.length === 1) {
      ctx.arc(p[0][0], p[0][1], item.size / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(...p[0]);
      for (let i = 1; i < p.length - 1; i++) ctx.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
      ctx.lineTo(...p[p.length - 1]);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  ctx.translate(item.x, item.y);
  ctx.rotate(item.angle);
  if (item.type === 'cover') {
    ctx.fillStyle = item.color;
    ctx.fillRect(-item.w / 2, -item.h / 2, item.w, item.h);
  } else if (item.type === 'image') {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(item.pic, -item.w / 2, -item.h / 2, item.w, item.h);
  } else {
    ctx.font = fontOf(item);
    ctx.fillStyle = item.color;
    ctx.textBaseline = 'alphabetic';
    ctx.translate(-item.w / 2, -item.h / 2);
    ctx.scale(item.stretch, 1);
    item.text.split('\n').forEach((l, i) => ctx.fillText(l, 0, (i * LINE + 0.95) * item.size));
  }
  ctx.restore();
}

/** Point in the item's own frame, its middle is zero. */
function toItem(item, x, y) {
  const c = Math.cos(item.angle), s = Math.sin(item.angle), dx = x - item.x, dy = y - item.y;
  return [dx * c + dy * s, dy * c - dx * s];
}
const strokeBox = (item) => {
  const xs = item.points.map(p => p[0]), ys = item.points.map(p => p[1]), half = item.size / 2;
  return [Math.min(...xs) - half, Math.min(...ys) - half, Math.max(...xs) + half, Math.max(...ys) + half];
};
function hits(item, x, y, near) {
  if (item.type === 'stroke') return item.points.some(p => Math.hypot(p[0] - x, p[1] - y) < item.size / 2 + near);
  const [a, b] = toItem(item, x, y);
  return Math.abs(a) < item.w / 2 + near && Math.abs(b) < item.h / 2 + near;
}
const moved = (item, dx, dy) => item.type === 'stroke'
  ? { ...item, points: item.points.map(p => [p[0] + dx, p[1] + dy]) }
  : { ...item, x: item.x + dx, y: item.y + dy };
function scaled(item, k) {
  if (item.type === 'text') return sized({ ...item, size: Math.max(4, item.size * k) });
  if (item.type !== 'stroke') return { ...item, w: Math.max(4, item.w * k), h: Math.max(4, item.h * k) };
  const [l, t, r, b] = strokeBox(item), cx = (l + r) / 2, cy = (t + b) / 2;
  return { ...item, size: item.size * k, points: item.points.map(p => [cx + (p[0] - cx) * k, cy + (p[1] - cy) * k]) };
}
/** The page turned clockwise by a quarter, [h] is its height before that. */
const turned = (item, h) => item.type === 'stroke'
  ? { ...item, points: item.points.map(([x, y]) => [h - y, x]) }
  : { ...item, x: h - item.y, y: item.x, angle: item.angle + Math.PI / 2 };

export function createPdfEditor({ toast, download, lift, layerPicture, readPicture }) {
  document.head.appendChild(document.createElement('style')).textContent = STYLE;
  const root = document.createElement('div');
  root.id = 'pdf'; root.className = 'player';
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Редактор PDF');
  root.innerHTML = LAYOUT;
  const textBox = document.createElement('div');
  textBox.id = 'pdfTextBox'; textBox.className = 'modal-backdrop';
  textBox.setAttribute('role', 'dialog'); textBox.setAttribute('aria-modal', 'true');
  textBox.innerHTML = TEXT_BOX;
  document.body.append(root, textBox);
  const q = (s) => root.querySelector(s);
  const stage = q('.pdf-stage'), canvas = q('.pdf-stage > canvas'), ctx = canvas.getContext('2d'), grid = q('.pdf-pages'), options = q('.pdf-options');

  let sources = [], pages = [], at = 0, name = '', past = [], future = [], changed = false, busy = false;
  let tool = 'hand', chosen = -1, view = { k: 1, x: 0, y: 0 }, whole = true, aim = null, draft = null, whenPicked = null;
  const pen = { color: '#1d4ed8', size: 2.5 }, marker = { color: '#ffe600', size: 14 }, type = { color: '#000000', size: 16, family: 'sans', bold: false }, cover = { color: 'auto' };
  // Drawn pages; a turned page is drawn anew
  const drawn = new Map();
  const page = () => pages[at];

  // ---- History: pages and items are never changed in place, so a step is just the old list ----
  function change(make) {
    past.push({ pages, at });
    if (past.length > 60) past.shift();
    future = [];
    pages = make(pages);
    at = Math.max(0, Math.min(at, pages.length - 1));
    changed = true;
    refresh();
  }
  const setItems = (make) => change(list => list.map((p, i) => i === at ? { ...p, items: make(p.items) } : p));
  function step(from, to) {
    if (!from.length) return;
    to.push({ pages, at });
    ({ pages, at } = from.pop());
    chosen = -1;
    changed = true;
    refresh(true);
  }

  // ---- Files ----
  async function addSource(file) {
    const { view: pdfjs, write } = await loadLibs();
    const bytes = new Uint8Array(await file.arrayBuffer());
    let doc;
    try {
      doc = await pdfjs.getDocument({ data: bytes.slice(), fontExtraProperties: true, cMapUrl: here('cmaps/'), standardFontDataUrl: here('standard_fonts/'), wasmUrl: here('wasm/') }).promise;
    } catch (e) {
      throw new Error(e && e.name === 'PasswordException' ? 'PDF закрыт паролем — такой не открыть' : 'Файл не читается как PDF');
    }
    try {
      await write.PDFDocument.load(bytes, { updateMetadata: false });
    } catch (e) {
      throw new Error(/encrypted/i.test(String(e)) ? 'PDF защищён от изменений автором' : 'PDF повреждён, изменить его не выйдет');
    }
    const src = sources.push({ bytes, doc }) - 1, list = [];
    for (let i = 0; i < doc.numPages; i++) {
      const p = await doc.getPage(i + 1), v = p.getViewport({ scale: 1 });
      list.push({ src, index: i, turn: 0, w: v.width, h: v.height, items: [] });
    }
    return list;
  }

  async function work(text, job) {
    if (busy) return;
    busy = true;
    toast(text);
    try { await job(); } catch (e) { toast(e.message || 'Не получилось'); }
    busy = false;
  }

  const openPdf = (file) => work('Открываю PDF…', async () => {
    const fresh = [];
    const old = sources;
    sources = [];
    try { fresh.push(...await addSource(file)); } catch (e) { sources = old; throw e; }
    start(fresh, file.name.replace(/\.pdf$/i, ''));
  });

  function start(list, title) {
    pages = list; at = 0; name = title; past = []; future = []; changed = false; chosen = -1;
    drawn.clear();
    setTool('hand');
    refresh(true);
  }

  const pagesFromPictures = async (files) => {
    const list = [];
    for (const f of files) {
      const pic = await readPicture(f);
      if (!pic) { toast('Картинка не открылась'); continue; }
      const k = A4[pic.width > pic.height ? 1 : 0] / pic.width, w = pic.width * k, h = pic.height * k;
      list.push({ src: -1, index: 0, turn: 0, w, h, items: [{ type: 'image', pic, x: w / 2, y: h / 2, w, h, angle: 0 }] });
    }
    return list;
  };
  const blankPage = () => ({ src: -1, index: 0, turn: 0, w: pages.length ? page().w : A4[0], h: pages.length ? page().h : A4[1], items: [] });

  // ---- Drawing ----
  /** Picture of the page itself, without edits. Resolves to null when it can't be drawn. */
  function pagePicture(p) {
    if (p.src < 0) return null;
    const key = `${p.src}/${p.index}/${p.turn}`;
    let entry = drawn.get(key);
    if (!entry) {
      entry = { canvas: null };
      drawn.set(key, entry);
      entry.ready = (async () => {
        const real = await sources[p.src].doc.getPage(p.index + 1);
        const scale = Math.min(4, 2600 / Math.max(p.w, p.h)), viewport = real.getViewport({ scale, rotation: (real.rotate + p.turn * 90) % 360 });
        const c = newCanvas(viewport.width, viewport.height);
        await real.render({ canvas: c, canvasContext: c.getContext('2d', { willReadFrequently: true }), viewport }).promise;
        entry.canvas = c;
        draw();
      })().catch(() => toast('Страница не нарисовалась'));
      // Big pictures: only a few pages are kept
      if (drawn.size > 6) drawn.delete(drawn.keys().next().value);
    }
    return entry;
  }

  function paintPage(c, p, picture) {
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, p.w, p.h);
    if (picture) c.drawImage(picture, 0, 0, p.w, p.h);
  }

  function draw() {
    const dpr = Math.min(3, window.devicePixelRatio || 1), w = stage.clientWidth, h = stage.clientHeight;
    if (!w) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const p = page();
    if (!p) return;
    ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, p.w, p.h); ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    const entry = pagePicture(p);
    paintPage(ctx, p, entry && entry.canvas);
    p.items.forEach((item, i) => drawItem(ctx, draft && draft.at === i ? draft.item : item));
    if (draft && draft.at === undefined) drawItem(ctx, draft.item);
    ctx.restore();
    const px = 1 / view.k;
    if (tool === 'edit' && p.lines) {
      ctx.strokeStyle = 'rgba(56,189,248,0.8)'; ctx.lineWidth = px;
      p.lines.forEach(l => { ctx.save(); ctx.translate(l.x, l.y); ctx.rotate(l.angle); ctx.strokeRect(-l.w / 2, -l.h / 2, l.w, l.h); ctx.restore(); });
    }
    const item = draft && draft.at === chosen ? draft.item : p.items[chosen];
    if (item) {
      const [cx, cy, bw, bh, angle] = frameOf(item);
      ctx.save();
      ctx.translate(cx, cy); ctx.rotate(angle);
      ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.5 * px; ctx.setLineDash([6 * px, 4 * px]);
      ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
      ctx.setLineDash([]);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath(); ctx.arc(bw / 2, bh / 2, 9 * px, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    if (aim) {
      ctx.lineWidth = 1.5 * px;
      [['#000000', 4], ['#ffffff', 2.5]].forEach(([color, r]) => { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(aim[0], aim[1], r * px, 0, Math.PI * 2); ctx.fill(); });
    }
  }
  function frameOf(item) {
    if (item.type !== 'stroke') return [item.x, item.y, item.w, item.h, item.angle];
    const [l, t, r, b] = strokeBox(item);
    return [(l + r) / 2, (t + b) / 2, r - l, b - t, 0];
  }

  function fit() {
    const p = page();
    if (!p) return;
    const w = stage.clientWidth, h = stage.clientHeight, k = Math.min((w - 16) / p.w, (h - 16) / p.h);
    whole = true;
    view = { k, x: (w - p.w * k) / 2, y: (h - p.h * k) / 2 };
  }
  /** The page can't be lost behind the edge. */
  function hold() {
    const p = page(), w = stage.clientWidth, h = stage.clientHeight, pad = 60;
    view.x = Math.max(pad - p.w * view.k, Math.min(w - pad, view.x));
    view.y = Math.max(pad - p.h * view.k, Math.min(h - pad, view.y));
  }

  function refresh(refit) {
    const open = pages.length > 0;
    q('.pdf-start').hidden = open;
    q('.pdf-nav').hidden = !open || tool === 'pages';
    q('.pdf-bottom').hidden = !open;
    q('.player-name').textContent = open ? name : 'Редактор PDF';
    ['undo', 'redo', 'save'].forEach(id => { q(`[data-do=${id}]`).hidden = !open; });
    q('[data-do=undo]').disabled = !past.length;
    q('[data-do=redo]').disabled = !future.length;
    if (open) {
      q('.pdf-nav span').textContent = `${at + 1} / ${pages.length}`;
      q('[data-do=prev]').disabled = at === 0;
      q('[data-do=next]').disabled = at === pages.length - 1;
      if (chosen >= page().items.length) chosen = -1;
      if (refit) fit();
      if (tool === 'edit') findLines();
    }
    renderOptions();
    grid.hidden = tool !== 'pages';
    if (tool === 'pages') renderGrid();
    draw();
  }

  // ---- Text of the document ----
  /** Lines of text on the page, joined from the pieces the file keeps them in. */
  async function findLines() {
    const p = page();
    if (p.lines || p.src < 0) return;
    const [{ view: pdfjs }, real] = [await loadLibs(), await sources[p.src].doc.getPage(p.index + 1)];
    await pagePicture(p).ready;
    const viewport = real.getViewport({ scale: 1, rotation: (real.rotate + p.turn * 90) % 360 }), content = await real.getTextContent(), lines = [];
    let last = null;
    for (const piece of content.items) {
      if (!piece.str || !piece.str.trim()) continue;
      const m = pdfjs.Util.transform(viewport.transform, piece.transform), angle = Math.atan2(m[1], m[0]), size = Math.hypot(m[2], m[3]), c = Math.cos(angle), s = Math.sin(angle);
      let font = '';
      try { font = real.commonObjs.get(piece.fontName).name || ''; } catch {}
      const kind = (content.styles[piece.fontName] || {}).fontFamily || '';
      const look = {
        family: /cour|mono|consol/i.test(font + kind) ? 'mono' : /times|serif|roman|georgia|garamond|cambria/i.test(font) || (/serif/.test(kind) && !/sans/.test(kind)) ? 'serif' : 'sans',
        bold: /bold|black|heavy|demi/i.test(font), italic: /italic|oblique/i.test(font),
      };
      // Along and across the line, in its own direction
      const along = m[4] * c + m[5] * s, across = m[5] * c - m[4] * s, gap = last ? along - last.end : 0;
      if (last && Math.abs(last.angle - angle) < 0.02 && Math.abs(last.across - across) < size * 0.3 && Math.abs(last.size - size) < size * 0.2 && gap > -size * 0.3 && gap < size * 1.5) {
        last.text += (gap > size * 0.15 && !last.text.endsWith(' ') ? ' ' : '') + piece.str;
        last.end = along + piece.width;
      } else {
        last = { text: piece.str, angle, size, across, start: along, end: along + piece.width, ...look };
        lines.push(last);
      }
    }
    p.lines = lines.map(l => {
      const c = Math.cos(l.angle), s = Math.sin(l.angle), w = l.end - l.start, h = l.size * LINE, a = l.start + w / 2, b = l.across - 0.95 * l.size + h / 2;
      return { ...l, w, h, x: a * c - b * s, y: a * s + b * c };
    });
    if (p === page() && tool === 'edit') {
      if (!lines.length) toast('На странице нет текста: это скан или картинка');
      renderOptions();
      draw();
    }
  }

  /** Paper and ink colours around a line, taken from the drawn page. */
  function colorsAt(p, box) {
    const entry = pagePicture(p), pic = entry && entry.canvas;
    if (!pic) return ['#ffffff', '#000000'];
    const k = pic.width / p.w, reachX = Math.abs(box.w * Math.cos(box.angle)) + Math.abs(box.h * Math.sin(box.angle)), reachY = Math.abs(box.w * Math.sin(box.angle)) + Math.abs(box.h * Math.cos(box.angle));
    const x = Math.max(0, Math.floor((box.x - reachX / 2) * k)), y = Math.max(0, Math.floor((box.y - reachY / 2) * k));
    const w = Math.max(1, Math.min(pic.width - x, Math.ceil(reachX * k))), h = Math.max(1, Math.min(pic.height - y, Math.ceil(reachY * k)));
    const d = pic.getContext('2d').getImageData(x, y, w, h).data, seen = new Map(), skip = Math.max(1, Math.floor(w * h / 20000)) * 4;
    for (let i = 0; i < d.length; i += skip) {
      const key = (d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | d[i + 2] >> 3, was = seen.get(key);
      if (was) was.n++; else seen.set(key, { n: 1, rgb: [d[i], d[i + 1], d[i + 2]] });
    }
    const all = [...seen.values()].sort((a, b) => b.n - a.n), paper = all[0].rgb, far = (c) => Math.hypot(...c.map((v, i) => v - paper[i]));
    const ink = all.reduce((best, c) => c.n > 2 && far(c.rgb) > far(best.rgb) ? c : best, all[0]).rgb;
    const hex = (c) => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
    return [hex(paper), far(ink) < 40 ? '#000000' : hex(ink)];
  }

  function askText(text, hint) {
    const area = textBox.querySelector('textarea'), [no, yes] = textBox.querySelectorAll('button');
    area.value = text;
    textBox.querySelector('.pdf-hint').textContent = hint;
    textBox.classList.add('show');
    area.focus();
    return new Promise(done => {
      const end = (value) => { textBox.classList.remove('show'); area.blur(); done(value); };
      no.onclick = () => end(null);
      yes.onclick = () => end(area.value);
    });
  }

  async function editItem(i) {
    const item = page().items[i], text = await askText(item.text, '');
    if (text === null || text === item.text) return;
    setItems(list => text.trim() ? list.map((x, n) => n === i ? sized({ ...item, text }, true) : x) : list.filter((_, n) => n !== i));
  }

  async function editLine(line) {
    const text = await askText(line.text, 'Пусто — строка будет закрыта. Шрифт подбирается похожий.');
    if (text === null || text === line.text) return;
    const p = page(), [paper, ink] = colorsAt(p, line);
    const patch = { type: 'cover', x: line.x, y: line.y, w: line.w + 2, h: line.h, angle: line.angle, color: paper };
    // The same letters must take the same room as in the document
    const before = sized({ type: 'text', text: line.text, size: line.size, family: line.family, bold: line.bold, italic: line.italic, stretch: 1, angle: line.angle });
    const stretch = Math.max(0.7, Math.min(1.35, line.w / before.w));
    const item = sized({ ...before, text, color: ink, stretch, x: line.x, y: line.y, w: line.w, h: line.h }, true);
    change(list => list.map((x, n) => n === at ? { ...x, lines: x.lines.filter(l => l !== line), items: [...x.items, patch, ...(text.trim() ? [item] : [])] } : x));
  }

  async function addText(x, y) {
    const text = await askText('', 'Текст потом можно двигать и менять размер.');
    if (!text || !text.trim()) return;
    const item = sized({ type: 'text', text, ...type, italic: false, stretch: 1, angle: 0, x, y });
    setTool('hand');
    setItems(list => [...list, { ...item, x: x + item.w / 2 }]);
    chosen = page().items.length - 1;
    refresh();
  }

  function addPicture(pic) {
    if (!pic) { toast('Картинка не открылась'); return; }
    const p = page(), k = Math.min(p.w * 0.5 / pic.width, p.h * 0.5 / pic.height);
    setTool('hand');
    setItems(list => [...list, { type: 'image', pic, x: p.w / 2, y: p.h / 2, w: pic.width * k, h: pic.height * k, angle: 0 }]);
    chosen = page().items.length - 1;
    refresh();
  }

  // ---- Touches ----
  const fingers = new Map();
  let grab = null, pinch = null;
  const spot = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const toPage = ([x, y]) => [(x - view.x) / view.k, (y - view.y) / view.k];
  const lifts = () => ['pen', 'marker', 'cover'].includes(tool);
  const aimed = (e) => { const [x, y] = spot(e); return toPage([x, y - (e.pointerType === 'touch' && lift.on && lifts() ? lift.length : 0)]); };

  canvas.addEventListener('pointerdown', (e) => {
    if (!page() || e.button === 2) return;
    canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, spot(e));
    if (fingers.size === 2) {
      grab = draft = aim = null;
      pinch = pinchNow();
      draw();
      return;
    }
    if (fingers.size > 2) return;
    const pt = aimed(e), near = 10 / view.k;
    grab = { from: spot(e), pt, moved: false, view: { ...view } };
    if (lifts() && lift.on && e.pointerType === 'touch') aim = pt;
    if (tool === 'hand') {
      const item = page().items[chosen];
      if (item) {
        const [cx, cy, bw, bh, angle] = frameOf(item), [a, b] = toItem({ x: cx, y: cy, angle }, ...pt);
        if (Math.hypot(a - bw / 2, b - bh / 2) < 22 / view.k) { grab.size = { item, cx, cy, far: Math.hypot(pt[0] - cx, pt[1] - cy) }; return; }
      }
      const i = page().items.findLastIndex(x => hits(x, ...pt, near));
      grab.item = i;
      if (i !== chosen) { chosen = i; renderOptions(); }
    }
    draw();
  });

  const pinchNow = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }; };

  canvas.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, spot(e));
    if (pinch && fingers.size >= 2) {
      const now = pinchNow(), p = page(), least = Math.min((stage.clientWidth - 16) / p.w, (stage.clientHeight - 16) / p.h) * 0.6;
      const k = Math.max(least, Math.min(12, view.k * now.d / Math.max(1, pinch.d))), grow = k / view.k;
      view = { k, x: now.x - (pinch.x - view.x) * grow, y: now.y - (pinch.y - view.y) * grow };
      whole = false;
      hold();
      pinch = now;
      draw();
      return;
    }
    if (!grab) return;
    const [x, y] = spot(e), pt = aimed(e);
    if (aim) aim = pt;
    if (!grab.moved && Math.hypot(x - grab.from[0], y - grab.from[1]) < 6) { draw(); return; }
    grab.moved = true;
    const dx = pt[0] - grab.pt[0], dy = pt[1] - grab.pt[1];
    if (grab.size) {
      const s = grab.size;
      draft = { at: chosen, item: scaled(s.item, Math.max(0.05, Math.hypot(pt[0] - s.cx, pt[1] - s.cy) / Math.max(1, s.far))) };
    } else if (tool === 'hand' && grab.item >= 0) {
      draft = { at: grab.item, item: moved(page().items[grab.item], dx, dy) };
    } else if (tool === 'pen' || tool === 'marker') {
      const look = tool === 'pen' ? pen : marker;
      if (!draft) draft = { item: { type: 'stroke', marker: tool === 'marker', ...look, points: [grab.pt] } };
      (e.getCoalescedEvents ? e.getCoalescedEvents() : [e]).forEach(c => draft.item.points.push(aimed(c)));
    } else if (tool === 'cover') {
      const box = { type: 'cover', x: (grab.pt[0] + pt[0]) / 2, y: (grab.pt[1] + pt[1]) / 2, w: Math.abs(dx), h: Math.abs(dy), angle: 0 };
      draft = { item: { ...box, color: cover.color === 'auto' ? 'rgba(56,189,248,0.45)' : cover.color } };
    } else {
      whole = false;
      view.x = grab.view.x + x - grab.from[0];
      view.y = grab.view.y + y - grab.from[1];
      hold();
    }
    draw();
  });

  function release(e) {
    if (!fingers.delete(e.pointerId)) return;
    if (fingers.size < 2) pinch = null;
    const g = grab, d = draft;
    if (fingers.size) return;
    grab = draft = aim = null;
    if (!g || e.type === 'pointercancel') { draw(); return; }
    if (d && d.at !== undefined) {
      setItems(list => list.map((x, i) => i === d.at ? d.item : x));
    } else if (d) {
      let item = d.item;
      if (item.type === 'cover') {
        if (item.w < 2 || item.h < 2) { draw(); return; }
        if (cover.color === 'auto') item = { ...item, color: colorsAt(page(), item)[0] };
      }
      setItems(list => [...list, item]);
    } else if (!g.moved) tap(g.pt);
    else draw();
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  function tap(pt) {
    const near = 10 / view.k, items = page().items;
    if (tool === 'text') addText(...pt);
    else if (tool === 'pen') setItems(list => [...list, { type: 'stroke', marker: false, ...pen, points: [pt] }]);
    else if (tool === 'edit') {
      const i = items.findLastIndex(x => x.type === 'text' && hits(x, ...pt, near)), line = (page().lines || []).filter(l => hits(l, ...pt, near)).sort((a, b) => Math.abs(toItem(a, ...pt)[1]) - Math.abs(toItem(b, ...pt)[1]))[0];
      if (i >= 0) editItem(i); else if (line) editLine(line);
    }
    draw();
  }

  // ---- Panels ----
  function chip(label, on, act) {
    const b = document.createElement('button');
    b.className = `text-btn${on ? ' on' : ''}`;
    b.textContent = label;
    b.addEventListener('click', act);
    options.appendChild(b);
    return b;
  }
  function palette(list, look, act = () => {}) {
    list.forEach(color => {
      const b = document.createElement('button');
      b.className = `draw-color${look.color === color ? ' on' : ''}`;
      b.style.background = color;
      b.setAttribute('aria-label', `Цвет ${color}`);
      b.addEventListener('click', () => { look.color = color; act(color); renderOptions(); });
      options.appendChild(b);
    });
    const any = document.createElement('input');
    any.type = 'color'; any.value = /^#/.test(look.color) ? look.color : '#000000';
    any.setAttribute('aria-label', 'Любой цвет');
    any.addEventListener('change', () => { look.color = any.value; act(any.value); renderOptions(); });
    options.appendChild(any);
  }
  function slider(label, look, min, max) {
    const l = document.createElement('label');
    l.className = 'draw-slider';
    l.innerHTML = `${label} <input type="range" min="${min}" max="${max}" step="0.5" style="width:90px;"><strong></strong>`;
    const [input, value] = l.children;
    input.value = String(look.size);
    value.textContent = look.size;
    input.addEventListener('input', () => { look.size = Number(input.value); value.textContent = input.value; });
    options.appendChild(l);
  }
  const say = (text) => { const s = document.createElement('span'); s.className = 'pdf-hint'; s.textContent = text; options.appendChild(s); };
  const swap = (make) => setItems(list => list.map((x, i) => i === chosen ? make(x) : x));

  function renderOptions() {
    options.innerHTML = '';
    root.querySelectorAll('.pdf-tools button').forEach(b => b.classList.toggle('on', b.dataset.tool === tool));
    if (!page()) return;
    const item = page().items[chosen];
    if (tool === 'hand' && item) {
      chip('🗑 Удалить', false, () => { const i = chosen; chosen = -1; setItems(list => list.filter((_, n) => n !== i)); });
      if (item.type !== 'stroke') chip('↻ 90°', false, () => swap(x => ({ ...x, angle: x.angle + Math.PI / 2 })));
      if (item.type === 'text') {
        chip('Изменить', false, () => editItem(chosen));
        chip('Жирный', item.bold, () => swap(x => sized({ ...x, bold: !x.bold })));
        fonts(item.family, family => swap(x => sized({ ...x, family })));
      }
      if (item.type !== 'image') palette(COLORS, { color: item.color }, color => swap(x => ({ ...x, color })));
    } else if (tool === 'hand') say('Тапни по добавленному, чтобы двигать. Два пальца — масштаб.');
    else if (tool === 'edit') say(page().src < 0 || (page().lines && !page().lines.length) ? 'Здесь нет текста, который можно править' : 'Тапни по строке, чтобы изменить её');
    else if (tool === 'text') {
      slider('Размер', type, 6, 72);
      chip('Жирный', type.bold, () => { type.bold = !type.bold; renderOptions(); });
      fonts(type.family, family => { type.family = family; renderOptions(); });
      palette(COLORS, type);
      say('Тапни туда, где нужен текст');
    } else if (tool === 'pen') { slider('Толщина', pen, 0.5, 20); palette(COLORS, pen); }
    else if (tool === 'marker') { slider('Толщина', marker, 4, 40); palette(MARKERS, marker); }
    else if (tool === 'cover') { chip('Цвет страницы', cover.color === 'auto', () => { cover.color = 'auto'; renderOptions(); }); palette(['#ffffff', '#000000'], cover); say('Обведи прямоугольником'); }
    else if (tool === 'image') {
      chip('Из файла', false, () => pick('picture', async files => addPicture(await readPicture(files[0]))));
      chip('Из слоя', false, () => { const pic = layerPicture(); if (pic) addPicture(pic); });
    } else {
      chip('↻ Повернуть', false, () => change(list => list.map((p, i) => i === at ? { ...p, turn: (p.turn + 1) % 4, w: p.h, h: p.w, lines: undefined, thumb: undefined, items: p.items.map(x => turned(x, p.h)) } : p)));
      chip('← Раньше', false, () => shift(-1));
      chip('Дальше →', false, () => shift(1));
      chip('🗑 Удалить', false, () => { if (pages.length === 1) toast('Это единственная страница'); else change(list => list.filter((_, i) => i !== at)); });
      chip('+ Пустая', false, () => insert([blankPage()]));
      chip('+ Картинки', false, () => pick('picture', files => work('Добавляю…', async () => insert(await pagesFromPictures(files)))));
      chip('+ Другой PDF', false, () => pick('pdf', files => work('Добавляю…', async () => insert(await addSource(files[0])))));
    }
  }
  function fonts(now, act) {
    [['sans', 'Обычный'], ['serif', 'С засечками'], ['mono', 'Машинка']].forEach(([id, label]) => chip(label, id === now, () => act(id)));
  }
  function shift(by) {
    const to = at + by;
    if (to < 0 || to >= pages.length) return;
    change(list => { const l = [...list]; l.splice(to, 0, ...l.splice(at, 1)); return l; });
    at = to;
    refresh(true);
  }
  function insert(list) {
    if (!list.length) return;
    change(old => [...old.slice(0, at + 1), ...list, ...old.slice(at + 1)]);
    at++;
    chosen = -1;
    refresh(true);
  }

  let gridJob = 0;
  async function renderGrid() {
    const job = ++gridJob, top = grid.scrollTop;
    const cells = pages.map((p, i) => {
      const b = document.createElement('button'), c = newCanvas(180, 180 * p.h / p.w);
      b.className = i === at ? 'on' : '';
      b.append(c, String(i + 1));
      b.addEventListener('click', () => {
        if (i === at) { setTool('hand'); return; }
        at = i; chosen = -1;
        refresh(true);
      });
      const g = c.getContext('2d');
      g.scale(180 / p.w, 180 / p.w);
      paintPage(g, p, p.thumb);
      p.items.forEach(x => drawItem(g, x));
      return [p, b, g];
    });
    grid.replaceChildren(...cells.map(c => c[1]));
    grid.scrollTop = top;
    for (const [p, , g] of cells) {
      if (p.thumb || p.src < 0) continue;
      try {
        const real = await sources[p.src].doc.getPage(p.index + 1), viewport = real.getViewport({ scale: 180 / p.w, rotation: (real.rotate + p.turn * 90) % 360 }), c = newCanvas(viewport.width, viewport.height);
        await real.render({ canvas: c, canvasContext: c.getContext('2d'), viewport }).promise;
        p.thumb = c;
      } catch { continue; }
      if (job !== gridJob) return;
      paintPage(g, p, p.thumb);
      p.items.forEach(x => drawItem(g, x));
    }
  }

  function setTool(id) {
    tool = id;
    if (id !== 'hand') chosen = -1;
    if (pages.length) refresh();
  }

  // ---- Saving ----
  /** Edits of a page as a picture; a page without its own content becomes a photo. */
  async function overlay(p, items) {
    const k = Math.min(200 / 72, 4200 / Math.max(p.w, p.h)), c = newCanvas(p.w * k, p.h * k), g = c.getContext('2d'), own = p.src < 0;
    g.scale(c.width / p.w, c.height / p.h);
    if (own) paintPage(g, p, null);
    items.forEach(x => drawItem(g, x));
    const blob = await new Promise(done => c.toBlob(done, own ? 'image/jpeg' : 'image/png', 0.92));
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function build() {
    const { write: { PDFDocument, PDFName, degrees, rgb } } = await loadLibs();
    const load = (s) => PDFDocument.load(s.bytes, { updateMetadata: false });
    const out = sources.length ? await load(sources[0]) : await PDFDocument.create(), own = sources.length ? out.getPages() : [];
    const others = new Map();
    for (let s = 1; s < sources.length; s++) {
      const used = pages.filter(p => p.src === s).map(p => p.index);
      if (used.length) (await out.copyPages(await load(sources[s]), used)).forEach((page, i) => others.set(`${s}/${used[i]}`, page));
    }
    const same = pages.length === own.length && pages.every((p, i) => p.src === 0 && p.index === i);
    if (!same) {
      // A page taken out of the tree loses what it had from its parents
      own.forEach(({ node }) => [['Resources', node.Resources()], ['MediaBox', node.MediaBox()], ['CropBox', node.CropBox()], ['Rotate', node.Rotate()]]
        .forEach(([key, value]) => { if (value) node.set(PDFName.of(key), value); }));
      for (let i = own.length - 1; i >= 0; i--) out.removePage(i);
    }
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i], target = p.src < 0 ? out.addPage([p.w, p.h]) : p.src === 0 ? own[p.index] : others.get(`${p.src}/${p.index}`);
      if (!same && p.src >= 0) out.addPage(target);
      if (p.src >= 0 && p.turn) target.setRotation(degrees((target.getRotation().angle + p.turn * 90) % 360));
      if (!p.items.length) continue;
      if (p.src < 0) { target.drawImage(await out.embedJpg(await overlay(p, p.items)), { x: 0, y: 0, width: p.w, height: p.h }); continue; }
      const { view: [x0, y0, x1, y1] } = await sources[p.src].doc.getPage(p.index + 1), turn = ((target.getRotation().angle % 360) + 360) % 360, w = x1 - x0, h = y1 - y0;
      // Lower left corner as the reader sees it, and the way from it
      const [x, y] = { 0: [x0, y0], 90: [x1, y0], 180: [x1, y1], 270: [x0, y1] }[turn], c = Math.cos(turn * Math.PI / 180), s = Math.sin(turn * Math.PI / 180);
      const width = turn % 180 ? h : w, height = turn % 180 ? w : h, unit = width / p.w;
      // Patches are drawn by the file itself, so they have clean edges; the rest goes in pictures between them
      for (let from = 0; from < p.items.length;) {
        const item = p.items[from];
        if (item.type === 'cover') {
          const ic = Math.cos(item.angle), is = Math.sin(item.angle), a = (item.x - item.w / 2 * ic - item.h / 2 * is) * unit, b = height - (item.y - item.w / 2 * is + item.h / 2 * ic) * unit;
          const [red, green, blue] = [1, 3, 5].map(n => parseInt(item.color.slice(n, n + 2), 16) / 255);
          target.drawRectangle({ x: x + a * c - b * s, y: y + a * s + b * c, width: item.w * unit, height: item.h * unit, rotate: degrees(turn - item.angle * 180 / Math.PI), color: rgb(red, green, blue) });
          from++;
          continue;
        }
        let to = from;
        while (to < p.items.length && p.items[to].type !== 'cover') to++;
        target.drawImage(await out.embedPng(await overlay(p, p.items.slice(from, to))), { x, y, width, height, rotate: degrees(turn) });
        from = to;
      }
    }
    return out.save();
  }

  const save = () => work('Сохраняю PDF…', async () => {
    const bytes = await build();
    download(new Blob([bytes], { type: 'application/pdf' }), `${name}_правка.pdf`);
    changed = false;
    toast('PDF сохранён в загрузки');
  });

  function pick(kind, act) { whenPicked = act; q(`[data-file=${kind}]`).click(); }
  root.querySelectorAll('input[type=file]').forEach(input => input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    if (files.length && whenPicked) whenPicked(files);
  }));

  TOOLS.forEach(([id, label]) => {
    const b = document.createElement('button');
    b.className = 'text-btn'; b.dataset.tool = id; b.textContent = label;
    b.addEventListener('click', () => setTool(id));
    q('.pdf-tools').appendChild(b);
  });
  const turnTo = (i) => { at = i; chosen = -1; refresh(true); };
  const acts = {
    close: () => { if (changed && !confirm('Выйти без сохранения? Правки пропадут.')) return; root.classList.remove('show'); sources.forEach(s => s.doc.loadingTask.destroy()); sources = []; pages = []; drawn.clear(); changed = false; },
    undo: () => step(past, future), redo: () => step(future, past), save,
    open: () => pick('pdf', files => openPdf(files[0])),
    fromPicture: () => pick('picture', files => work('Собираю PDF…', async () => { const list = await pagesFromPictures(files); if (list.length) { start(list, 'Картинки'); changed = true; } })),
    blank: () => start([blankPage()], 'Новый'),
    prev: () => turnTo(at - 1), next: () => turnTo(at + 1),
  };
  root.querySelectorAll('[data-do]').forEach(b => b.addEventListener('click', () => acts[b.dataset.do]()));
  // A page enlarged by the user stays as it is when the panels or the keyboard take the room
  new ResizeObserver(() => { if (pages.length) { if (whole) fit(); else hold(); draw(); } }).observe(stage);

  return {
    show() { root.classList.add('show'); refresh(true); loadLibs().catch(() => toast('Редактор PDF не загрузился — проверь интернет')); },
  };
}
