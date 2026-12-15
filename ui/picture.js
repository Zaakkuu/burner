// Disc picture tab: lay out art on a round template, preview the dithered result, burn it with the tested scripts.
(() => {
  const { call, $, esc, ask, tell, preflight } = B;
  const S = 680, N = 2400; // screen canvas px, export px (fill_mist.py assumes 2400)
  const MEDIA = {
    dvd: { inner: 23.9915, outer: 57.9649, mid: 'MCC 03RG20', mins: 16, label: 'DVD-R' },
    cd: { inner: 24.5, outer: 58, mid: null, mins: 9, label: 'CD-R' },
  };
  let media = 'dvd';

  const root = $('#picture');
  root.innerHTML = `
<div class="pic">
  <div class="pic-stage">
    <canvas id="pic-c"></canvas>
    <svg id="pic-guide" width="${S}" height="${S}"></svg>
    <canvas id="pic-pv" width="${S}" height="${S}" hidden></canvas>
  </div>
  <div class="pic-side">
    <h2>disc</h2>
    <div class="row">
      <label><input type="radio" name="pic-media" value="dvd" checked> DVD-R <span class="dim">MCC 03RG20 only</span></label>
      <label><input type="radio" name="pic-media" value="cd"> CD-R</label>
    </div>
    <h2>add</h2>
    <div class="row">
      <button id="pic-add">picture</button><input type="file" id="pic-file" accept="image/png,image/jpeg" multiple hidden>
      <button id="pic-text">curved text</button>
      <span class="dim">or drop a picture on the disc</span>
    </div>
    <h2>layers <span class="dim">top first</span></h2>
    <div id="pic-layers"></div>
    <div class="row">
      <button id="pic-up">up</button><button id="pic-down">down</button><button id="pic-del">delete</button>
      <span class="grow"></span><button id="pic-undo" class="link">undo</button><button id="pic-redo" class="link">redo</button>
    </div>
    <div id="pic-sel"></div>
    <h2>mist</h2>
    <div class="row">
      <button id="pic-mist">fill empty black</button><button id="pic-mist2">another</button>
      <button id="pic-nomist" class="link">remove</button>
    </div>
    <h2>burn</h2>
    <div class="row"><label class="grow">name <input type="text" id="pic-name" class="grow"></label></div>
    <div class="row">
      <button id="pic-pvbtn">show burn result</button><button id="pic-save">save</button>
      <span class="grow"></span><button id="pic-burn" class="hot">burn</button>
    </div>
    <p id="pic-msg" class="dim num"></p>
  </div>
</div>`;
  $('#pic-name').value = 'disc-' + new Date().toISOString().slice(0, 10);
  const msg = (t) => { $('#pic-msg').textContent = t; };

  // flat square handles in paper colour (ink would vanish on the black disc)
  const handles = { cornerStyle: 'rect', transparentCorners: false, cornerColor: '#efece4', cornerStrokeColor: '#141414', borderColor: '#efece4', cornerSize: 9, borderScaleFactor: 1 };
  [fabric.FabricObject, fabric.InteractiveFabricObject].forEach((c) => c && c.ownDefaults && Object.assign(c.ownDefaults, handles));
  // 2D filters: WebGL backend caps texture size and big photos come out wrong
  if (fabric.setFilterBackend && fabric.Canvas2dFilterBackend) fabric.setFilterBackend(new fabric.Canvas2dFilterBackend());

  const canvas = new fabric.Canvas('pic-c', { width: S, height: S, backgroundColor: '#000', preserveObjectStacking: true });
  const objs = () => canvas.getObjects();

  // guides: an SVG over the canvas, never part of the export
  function drawGuides() {
    const m = MEDIA[media], c = S / 2, rin = c * m.inner / m.outer;
    $('#pic-guide').innerHTML = `
<defs><pattern id="pic-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
<line x1="0" y1="0" x2="0" y2="7" stroke="#efece4" stroke-opacity=".45"/></pattern></defs>
<path d="M0 0H${S}V${S}H0Z M${c} 0a${c} ${c} 0 1 0 .01 0Z" fill="#efece4" fill-opacity=".55" fill-rule="evenodd"/>
<circle cx="${c}" cy="${c}" r="${c - 0.5}" fill="none" stroke="#efece4" stroke-opacity=".6"/>
<circle cx="${c}" cy="${c}" r="${rin}" fill="url(#pic-hatch)" stroke="#efece4" stroke-opacity=".7"/>`;
  }
  drawGuides();
  root.querySelectorAll('[name=pic-media]').forEach((r) => r.onchange = () => { media = r.value; drawGuides(); hidePv(); });

  // ---------- undo ----------
  const PROPS = ['name', 'selectable', 'evented', 'curve', 'adj', 'mistHidden', 'lockMovementX', 'lockMovementY', 'lockScalingX', 'lockScalingY'];
  let hist = [], fut = [], restoring = false;
  function snap() {
    if (restoring) return;
    hist.push(JSON.stringify(canvas.toObject(PROPS)));
    if (hist.length > 60) hist.shift(); // ponytail: 60 steps; images are blob: URLs so snapshots stay small
    fut = [];
    refresh();
  }
  async function restore(s) {
    restoring = true;
    await canvas.loadFromJSON(s);
    canvas.renderAll();
    restoring = false;
    refresh();
  }
  async function undo() { if (hist.length < 2) return; fut.push(hist.pop()); await restore(hist.at(-1)); }
  async function redo() { if (!fut.length) return; const s = fut.pop(); hist.push(s); await restore(s); }
  $('#pic-undo').onclick = undo;
  $('#pic-redo').onclick = redo;
  document.addEventListener('keydown', (e) => {
    if (!root.classList.contains('on') || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    if (e.key === 'Delete') del();
  });

  // ---------- adding ----------
  async function addImage(file) {
    hidePv();
    const img = await fabric.FabricImage.fromURL(URL.createObjectURL(file)); // ponytail: blob URLs never revoked, fine per session
    img.set({ name: file.name, adj: { b: 0, c: 0, l: 0, r: 0, t: 0, bt: 0 } });
    img.scale(Math.max(S / img.width, S / img.height)); // disc art is made full-disc: cover the whole disc
    canvas.add(img);
    canvas.centerObject(img);
    canvas.setActiveObject(img);
    snap();
  }
  $('#pic-add').onclick = () => $('#pic-file').click();
  $('#pic-file').onchange = async (e) => { for (const f of e.target.files) await addImage(f); e.target.value = ''; };
  const stage = root.querySelector('.pic-stage');
  stage.addEventListener('dragover', (e) => e.preventDefault());
  stage.addEventListener('drop', async (e) => {
    e.preventDefault();
    for (const f of e.dataTransfer.files) if (/image\/(png|jpeg)/.test(f.type)) await addImage(f);
  });

  // curved text: a circle path centred on the disc; top runs clockwise, bottom runs anticlockwise so both read upright
  const baseAngle = (c) => {
    const w = new fabric.Text(c.text || ' ', { fontSize: c.size, fontFamily: c.font }).width;
    const half = (w / 2 / (c.rr * S / 2)) * 180 / Math.PI;
    return c.side === 'top' ? 90 - half : -(90 - half);
  };
  function buildText(c) {
    const r = c.rr * S / 2, x0 = S / 2 - r, y = S / 2, sw = c.side === 'top' ? 1 : 0;
    const path = new fabric.Path(`M ${x0} ${y} a ${r} ${r} 0 1 ${sw} ${2 * r} 0 a ${r} ${r} 0 1 ${sw} ${-2 * r} 0`, { fill: '', stroke: '', visible: false });
    return new fabric.Text(c.text || ' ', {
      path, objectCaching: false, // cache box is cut to the path bounds and clips the first letter
      fontSize: c.size, fontFamily: c.font, fill: '#fff', originX: 'center', originY: 'center',
      left: S / 2, top: S / 2, angle: baseAngle(c) + c.turn, name: 'text', curve: { ...c },
      lockMovementX: true, lockMovementY: true, lockScalingX: true, lockScalingY: true, // stays on the disc centre; size/radius come from the panel
    });
  }
  $('#pic-text').onclick = () => {
    hidePv();
    const t = buildText({ text: 'TITLE', size: 34, rr: 0.86, side: 'top', turn: 0, font: 'Bitstream Charter' });
    canvas.add(t);
    canvas.setActiveObject(t);
    snap();
  };
  let keepPanel = false; // rebuilding the panel mid-drag would kill the slider being dragged
  function replaceText(o, c) {
    const i = objs().indexOf(o), n = buildText(c);
    keepPanel = true;
    canvas.remove(o);
    canvas.insertAt(i, n);
    canvas.setActiveObject(n);
    keepPanel = false;
    canvas.requestRenderAll();
    return n;
  }

  // ---------- layers ----------
  const label = (o) => o.name === 'mist' ? 'mist fill (flattened)' : o.curve ? 'text: ' + o.text : (o.name || o.type);
  function refresh() {
    const act = canvas.getActiveObject(), list = objs();
    $('#pic-layers').innerHTML = list.map((o, i) => [o, i]).reverse().map(([o, i]) =>
      `<div class="pic-layer${o === act ? ' on' : ''}${o.visible ? '' : ' off'}" data-i="${i}">
        <span class="grow">${esc(label(o))}</span><button class="link" data-vis="${i}">${o.visible ? 'hide' : 'show'}</button></div>`
    ).join('') || '<p class="dim">nothing yet</p>';
    const hasMist = list.some((o) => o.name === 'mist');
    $('#pic-mist2').disabled = $('#pic-nomist').disabled = !hasMist;
    if (!keepPanel) selPanel(act);
  }
  $('#pic-layers').onclick = (e) => {
    const vis = e.target.dataset.vis, row = e.target.closest('.pic-layer');
    if (vis !== undefined) {
      const o = objs()[+vis];
      o.visible = !o.visible;
      o.mistHidden = false;
      if (!o.visible && canvas.getActiveObject() === o) canvas.discardActiveObject();
      canvas.requestRenderAll();
      return snap();
    }
    if (!row) return;
    const o = objs()[+row.dataset.i];
    if (o.selectable !== false && o.visible) { canvas.setActiveObject(o); canvas.requestRenderAll(); refresh(); }
  };
  const act = () => canvas.getActiveObject();
  $('#pic-up').onclick = () => { const o = act(); if (o) { canvas.bringObjectForward(o); snap(); } };
  $('#pic-down').onclick = () => { const o = act(); if (o) { canvas.sendObjectBackwards(o); snap(); } };
  function del() { const o = act(); if (!o) return; canvas.remove(o); canvas.discardActiveObject(); canvas.requestRenderAll(); snap(); }
  $('#pic-del').onclick = del;

  // ---------- selected object panel ----------
  const slider = (k, label, v, min, max, step) =>
    `<label class="pic-sl"><span>${label}</span><input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${v}"></label>`;
  function selPanel(o) {
    const el = $('#pic-sel');
    if (!o) { el.innerHTML = ''; return; }
    if (o.curve) {
      const c = o.curve;
      el.innerHTML = `<h2>selected text</h2>
        <div class="row"><input type="text" data-k="text" class="grow" value="${esc(c.text)}"></div>
        <div class="row">
          <select data-k="side"><option value="top"${c.side === 'top' ? ' selected' : ''}>top, clockwise</option><option value="bottom"${c.side === 'bottom' ? ' selected' : ''}>bottom, upright</option></select>
          <select data-k="font">${['Bitstream Charter', 'DejaVu Serif', 'DejaVu Sans', 'DejaVu Sans Mono', 'DotGothic16', 'Courier 10 Pitch']
            .map((f) => `<option${f === c.font ? ' selected' : ''}>${f}</option>`).join('')}</select>
        </div>
        ${slider('size', 'size', c.size, 10, 120, 1)}${slider('rr', 'radius', c.rr, 0.42, 0.98, 0.005)}${slider('turn', 'turn', c.turn, -180, 180, 1)}`;
      el.oninput = (e) => {
        const k = e.target.dataset.k;
        if (!k) return;
        const cur = canvas.getActiveObject(), v = e.target.type === 'range' ? +e.target.value : e.target.value;
        replaceText(cur, { ...cur.curve, [k]: v });
      };
      el.onchange = () => snap();
    } else if (o instanceof fabric.FabricImage) {
      const a = o.adj || (o.adj = { b: 0, c: 0, l: 0, r: 0, t: 0, bt: 0 });
      el.innerHTML = `<h2>selected picture</h2>
        ${slider('b', 'brightness', a.b, -1, 1, 0.02)}${slider('c', 'contrast', a.c, -1, 1, 0.02)}
        ${slider('l', 'crop left', a.l, 0, 0.9, 0.005)}${slider('r', 'crop right', a.r, 0, 0.9, 0.005)}
        ${slider('t', 'crop top', a.t, 0, 0.9, 0.005)}${slider('bt', 'crop bottom', a.bt, 0, 0.9, 0.005)}`;
      el.oninput = (e) => {
        const k = e.target.dataset.k, cur = canvas.getActiveObject();
        if (!k || !cur) return;
        cur.adj = { ...cur.adj, [k]: +e.target.value };
        applyAdj(cur);
      };
      el.onchange = () => snap();
    } else el.innerHTML = '';
  }
  // ponytail: crop = four edge sliders on Fabric's own cropX/cropY/width/height, no drag-to-crop box
  function applyAdj(o) {
    const a = o.adj, e = o.getOriginalElement ? o.getOriginalElement() : o.getElement();
    const W = e.naturalWidth || e.width, H = e.naturalHeight || e.height;
    a.r = Math.min(a.r, 0.95 - a.l);
    a.bt = Math.min(a.bt, 0.95 - a.t);
    o.filters = (a.b || a.c) ? [new fabric.filters.Brightness({ brightness: a.b }), new fabric.filters.Contrast({ contrast: a.c })] : [];
    o.applyFilters();
    o.set({ cropX: a.l * W, cropY: a.t * H, width: W * (1 - a.l - a.r), height: H * (1 - a.t - a.bt) });
    o.setCoords();
    canvas.requestRenderAll();
  }

  canvas.on('selection:created', refresh);
  canvas.on('selection:updated', refresh);
  canvas.on('selection:cleared', refresh);
  canvas.on('object:modified', (e) => {
    const o = e.target;
    if (o && o.curve) o.curve.turn = Math.round(((o.angle - baseAngle(o.curve) + 540) % 360) - 180); // rotate handle feeds the turn slider
    snap();
  });

  // ---------- export ----------
  // 2400 px grey, hub and outside-the-disc forced black. dither=true adds Floyd-Steinberg black/white (what gets burned).
  function render(dither) {
    const m = MEDIA[media], c = N / 2, rin2 = (c * m.inner / m.outer) ** 2, rout2 = c * c;
    const g = document.createElement('canvas');
    g.width = g.height = N;
    const x = g.getContext('2d');
    x.drawImage(canvas.toCanvasElement(N / S), 0, 0, N, N);
    const img = x.getImageData(0, 0, N, N), p = img.data;
    const grey = new Float32Array(N * N), keep = new Uint8Array(N * N);
    for (let yy = 0; yy < N; yy++) {
      for (let xx = 0; xx < N; xx++) {
        const i = yy * N + xx, d2 = (xx + 0.5 - c) ** 2 + (yy + 0.5 - c) ** 2;
        keep[i] = d2 >= rin2 && d2 <= rout2 ? 1 : 0;
        const v = keep[i] ? (p[i * 4] * 299 + p[i * 4 + 1] * 587 + p[i * 4 + 2] * 114) / 1000 : 0; // same weights as PIL "L"
        grey[i] = v;
        p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v;
        p[i * 4 + 3] = 255;
      }
    }
    x.putImageData(img, 0, 0);
    if (!dither) return { grey: g };
    for (let yy = 0; yy < N; yy++) {
      for (let xx = 0; xx < N; xx++) {
        const i = yy * N + xx, old = grey[i], nw = old < 128 ? 0 : 255, err = old - nw;
        grey[i] = nw;
        if (xx + 1 < N) grey[i + 1] += err * 7 / 16;
        if (yy + 1 < N) {
          if (xx > 0) grey[i + N - 1] += err * 3 / 16;
          grey[i + N] += err * 5 / 16;
          if (xx + 1 < N) grey[i + N + 1] += err / 16;
        }
      }
    }
    const d = document.createElement('canvas');
    d.width = d.height = N;
    const dx = d.getContext('2d'), di = dx.createImageData(N, N), q = di.data;
    for (let i = 0; i < N * N; i++) {
      const v = keep[i] ? grey[i] : 0; // re-mask: diffused error must not leave dots in the hub
      q[i * 4] = q[i * 4 + 1] = q[i * 4 + 2] = v;
      q[i * 4 + 3] = 255;
    }
    dx.putImageData(di, 0, 0);
    return { grey: g, dith: d };
  }

  // ---------- preview ----------
  function hidePv() { $('#pic-pv').hidden = true; $('#pic-pvbtn').textContent = 'show burn result'; }
  $('#pic-pvbtn').onclick = async () => {
    if (!$('#pic-pv').hidden) return hidePv();
    msg('dithering…');
    await new Promise((r) => setTimeout(r, 20)); // let the message paint before the 2400 px loop
    const { dith } = render(true), pv = $('#pic-pv'), x = pv.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.clearRect(0, 0, S, S);
    x.drawImage(dith, 0, 0, S, S);
    pv.hidden = false;
    $('#pic-pvbtn').textContent = 'back to editing';
    msg('black and white dots, as the laser writes them');
  };

  // ---------- mist ----------
  const baseName = () => $('#pic-name').value.trim() || 'disc';
  async function doMist() {
    hidePv();
    $('#pic-mist').disabled = true;
    msg('mist: working… (about 20 s)');
    try {
      const old = objs().find((o) => o.name === 'mist');
      if (old) canvas.remove(old);
      objs().forEach((o) => { if (o.mistHidden) { o.visible = true; o.mistHidden = false; } });
      canvas.discardActiveObject();
      const path = await call('save_png', { name: baseName() + '_premist', b64: render(false).grey.toDataURL('image/png') });
      const url = await call('mist', { path, seed: Math.floor(Math.random() * 1e6) });
      const img = await fabric.FabricImage.fromURL(URL.createObjectURL(await (await fetch(url)).blob()));
      img.set({ name: 'mist', selectable: false, evented: false, originX: 'left', originY: 'top', left: 0, top: 0 });
      img.scaleToWidth(S);
      // mist output already contains the art, so hide the originals (kept in the list, "remove" brings them back)
      objs().forEach((o) => { if (o.visible) { o.visible = false; o.mistHidden = true; } });
      canvas.insertAt(0, img);
      canvas.requestRenderAll();
      snap();
      msg('');
    } catch (e) {
      await restore(hist.at(-1));
      msg('');
      tell(`<p class="bad">Mist failed.</p><pre>${esc(e)}</pre>`);
    } finally {
      $('#pic-mist').disabled = false;
    }
  }
  $('#pic-mist').onclick = doMist;
  $('#pic-mist2').onclick = doMist;
  $('#pic-nomist').onclick = () => {
    const m = objs().find((o) => o.name === 'mist');
    if (m) canvas.remove(m);
    objs().forEach((o) => { if (o.mistHidden) { o.visible = true; o.mistHidden = false; } });
    canvas.requestRenderAll();
    snap();
  };

  // ---------- save / burn ----------
  async function saveBoth() {
    msg('making the 2400 px files…');
    await new Promise((r) => setTimeout(r, 20));
    const r = render(true);
    await call('save_png', { name: baseName() + '_grey', b64: r.grey.toDataURL('image/png') });
    const path = await call('save_png', { name: baseName() + '_burn', b64: r.dith.toDataURL('image/png') });
    msg('saved ' + path);
    return path;
  }
  $('#pic-save').onclick = () => saveBoth().catch((e) => tell(`<p class="bad">${esc(e)}</p>`));

  $('#pic-burn').onclick = async () => {
    const btn = $('#pic-burn'), m = MEDIA[media];
    if (!objs().some((o) => o.visible)) return tell('<p>The disc is empty. Add a picture first.</p>');
    btn.disabled = true;
    try {
      msg('checking the drive…');
      let pf;
      try { pf = await preflight(media, m.mid); } catch (e) { msg(''); return tell(`<p>${esc(e)}</p>`); }
      const path = await saveBoth();
      const ok = await ask(`<p>Burn this picture?</p>
        <p class="num">${m.label} · ${esc(pf.disc.note)}<br>${esc(path)}<br>about ${m.mins} min</p>
        ${pf.disc.rw ? '<p class="maybe">This is a CD-RW. The CD numbers were tuned on Verbatim CD-R.</p>' : ''}
        ${pf.hot !== null ? `<p class="bad">The drive finished a burn ${pf.hot} min ago. A hot drive can fail. Give it 15 min.</p>` : ''}
        <p>Do not close the lid. Sleep is blocked.</p>`, 'burn');
      if (!ok) { msg(''); return; }
      B.openLog('burning picture');
      msg('burning… do not close the lid');
      const res = await call('burn_picture', { path, media });
      msg('');
      tell(`<p>${esc(res)}</p>`);
    } catch (e) {
      msg('');
      tell(`<p class="bad">${esc(e)}</p>`);
    } finally {
      btn.disabled = false;
    }
  };

  snap();
})();
