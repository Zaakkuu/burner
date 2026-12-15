// Music CD tab: Spotify link (or a typed list) -> find each song -> check -> fit on the disc -> burn.
(() => {
  const { call, $, esc, ask, tell, preflight, openLog, fmt } = B;
  const LIMIT = 359846;           // sectors on a blank 80-min CD-R = 79:57
  const sectors = (s) => Math.ceil(s * 75) + 150;   // +150 = the 2 s gap before each song
  const root = $('#music');

  root.innerHTML = `
    <div class="row">
      <span class="dim">project</span>
      <input type="text" id="m-name" placeholder="name" size="22">
      <button id="m-save">save</button>
      <button id="m-clear">clear</button>
      <select id="m-open"><option value="">open…</option></select>
    </div>

    <h2>1. songs</h2>
    <div class="row">
      <input type="text" id="m-url" class="grow" placeholder="Spotify link, YouTube playlist, or YouTube video with chapters">
      <button id="m-get">get songs</button>
      <button class="link" id="m-typed">or type a list</button>
    </div>
    <div id="m-list-box" hidden>
      <p class="dim">One song per line: <code>artist - title</code></p>
      <textarea id="m-list" rows="8" style="width:100%;font:13px var(--mono);background:transparent;border:1px solid var(--ink);padding:6px"></textarea>
      <div class="row end"><button id="m-list-go">use this list</button></div>
    </div>

    <h2>2. check</h2>
    <div class="row">
      <button id="m-find">find all</button>
      <button id="m-dl">download all</button>
      <button id="m-stop" class="link">stop playing</button>
      <span id="m-busy" class="dim"></span>
    </div>
    <p class="dim" style="margin:6px 0">
      <span class="ok">found</span> = length within 3 s of Spotify.
      <span class="maybe">doubtful</span> = listen first.
      <span class="bad">missing</span> = paste your own link or file.
      Drag rows to reorder.
    </p>
    <table>
      <thead><tr><th>#</th><th>song</th><th class="num">len</th><th>match</th><th></th><th></th></tr></thead>
      <tbody id="m-rows"></tbody>
    </table>

    <h2>3. fit</h2>
    <div class="bar" id="m-bar"><i></i></div>
    <div class="row"><span id="m-fit" class="num"></span></div>

    <h2>4. burn</h2>
    <div class="row">
      <span class="dim">disc title</span> <input type="text" id="m-album" size="26">
      <label><input type="checkbox" id="m-text" checked> CD-Text <span class="dim">(names on the car stereo; untested on this drive)</span></label>
      <span class="grow"></span>
      <button class="hot" id="m-burn">burn CD</button>
    </div>
  `;

  // song: {title, artists, ms, cands:[], pick, url, status, wav, secs, dropped}
  let songs = [];

  const main = (artists) => String(artists || '').split(',')[0].trim();
  const target = (s) => s.ms ? s.ms / 1000 : null;
  const len = (s) => s.secs ?? (s.cands[s.pick]?.secs) ?? target(s);

  function grade(s) {
    const c = s.cands[s.pick];
    if (s.status === 'own') return;
    if (!c) { s.status = 'missing'; return; }
    const t = target(s);
    if (t === null || c.secs == null) { s.status = 'doubtful'; return; }
    s.status = Math.abs(c.secs - t) <= 3 ? 'found' : 'doubtful';
  }

  // ---------- table ----------
  function draw() {
    const tb = $('#m-rows');
    tb.innerHTML = '';
    songs.forEach((s, i) => {
      const c = s.cands[s.pick];
      const tr = document.createElement('tr');
      tr.draggable = true;
      tr.dataset.i = i;
      if (s.dropped) tr.style.opacity = 0.35;
      const cls = { found: 'ok', own: 'ok', doubtful: 'maybe', missing: 'bad' }[s.status] || 'dim';
      const match = s.status === 'own'
        ? `<span class="ok">own</span> <span class="dim">${esc(s.url)}</span>`
        : c ? `<span class="${cls}">${esc(s.status)}</span> ${esc(c.title)} <span class="dim">· ${esc(c.by || c.src)} · <span class="num">${c.secs ? fmt(c.secs) : '?'}</span></span>`
        : `<span class="${cls}">${esc(s.status || '')}</span>`;
      tr.innerHTML = `
        <td class="num dim">${i + 1}</td>
        <td>${esc(s.title)} <span class="dim">· ${esc(s.artists)}</span></td>
        <td class="num">${target(s) ? fmt(target(s)) : ''}</td>
        <td class="m-match">${match}${s.wav ? ' <span class="dim num">· wav ' + fmt(s.secs) + '</span>' : ''}</td>
        <td class="num dim">${s.busy || ''}</td>
        <td style="white-space:nowrap">
          <button class="link" data-a="play">play</button>
          <button class="link" data-a="other" ${s.cands.length > 1 ? '' : 'disabled'}>other</button>
          <button class="link" data-a="own">own</button>
          <button class="link" data-a="drop">${s.dropped ? 'keep' : 'drop'}</button>
        </td>`;
      tb.appendChild(tr);
    });
    fit();
  }

  $('#m-rows').onclick = async (e) => {
    const a = e.target.dataset?.a;
    if (!a) return;
    const i = +e.target.closest('tr').dataset.i, s = songs[i];
    if (a === 'play') {
      const src = s.wav || s.url || s.cands[s.pick]?.url;
      if (src) {
        const chapter = s.wav ? null : s.chapter;
        call('play', { src, start: chapter?.start, end: chapter?.end }).catch((err) => tell(esc(err)));
      }
    } else if (a === 'other') {
      s.pick = (s.pick + 1) % s.cands.length;
      s.url = s.cands[s.pick].url; s.wav = null; s.secs = null; s.chapter = null; s.video = null; grade(s); draw();
    } else if (a === 'drop') {
      s.dropped = !s.dropped; draw();
    } else if (a === 'own') {
      const td = e.target.closest('tr').querySelector('.m-match');
      td.innerHTML = '<input type="text" style="width:100%" placeholder="YouTube/SoundCloud link or /path/to/file, then Enter">';
      const inp = td.querySelector('input');
      inp.focus();
      inp.onkeydown = (k) => {
        if (k.key === 'Escape') draw();
        if (k.key !== 'Enter' || !inp.value.trim()) return;
        s.url = inp.value.trim(); s.status = 'own'; s.wav = null; s.secs = null; s.chapter = null; s.video = null; draw();
      };
    }
  };

  // drag to reorder
  let dragFrom = null;
  $('#m-rows').addEventListener('dragstart', (e) => { dragFrom = +e.target.closest('tr').dataset.i; });
  $('#m-rows').addEventListener('dragover', (e) => e.preventDefault());
  $('#m-rows').addEventListener('drop', (e) => {
    e.preventDefault();
    const tr = e.target.closest('tr');
    if (!tr || dragFrom === null) return;
    const [s] = songs.splice(dragFrom, 1);
    songs.splice(+tr.dataset.i, 0, s);
    dragFrom = null; draw();
  });

  // ---------- fit bar ----------
  function fit() {
    const kept = songs.filter((s) => !s.dropped);
    const used = kept.reduce((n, s) => n + sectors(len(s) || 0), 0);
    const over = used > LIMIT;
    $('#m-bar').classList.toggle('over', over);
    $('#m-bar > i').style.width = Math.min(100, used / LIMIT * 100) + '%';
    const left = (LIMIT - used) / 75;
    $('#m-fit').innerHTML = `${kept.length} songs · ${fmt(used / 75)} of 79:57 · ` +
      (over ? `<span class="bad">${fmt(-left)} too long. Drop songs.</span>` : `${fmt(left)} free`);
    return { kept, over };
  }

  // ---------- getting songs ----------
  $('#m-get').onclick = async () => {
    const url = $('#m-url').value.trim();
    if (!url) return;
    busy('reading link…');
    try {
      const r = await call('playlist', { url });
      // YouTube videos and playlist songs come already matched
      songs = r.tracks.map((t) => t.url
        ? { ...t, cands: [{ url: t.url, title: t.title, by: t.artists, secs: t.ms / 1000, src: 'yt' }], pick: 0, status: 'found' }
        : { ...t, cands: [], pick: 0, status: '' });
      if (!$('#m-name').value) $('#m-name').value = r.name;
      if (!$('#m-album').value) $('#m-album').value = r.name;
      await tooLong();
      draw();
    } catch (err) { tell(`<p>Could not read that link.</p><p class="dim">${esc(err)}</p><p>Use “or type a list” instead.</p>`); }
    busy('');
  };

  // In list order, start a new disc whenever the next song would not fit.
  function packDiscs(list) {
    const discs = [[]];
    let used = 0;
    for (const s of list) {
      const n = sectors(len(s) || 0);
      if (used + n > LIMIT && discs.at(-1).length) { discs.push([]); used = 0; }
      discs.at(-1).push(s); used += n;
    }
    return discs;
  }

  // Over 80 min: ask for several CDs (each saved as its own project) or just the first 80 min.
  async function tooLong() {
    const discs = packDiscs(songs);
    if (discs.length < 2) return;
    const total = songs.reduce((n, s) => n + sectors(len(s) || 0), 0) / 75;
    const many = await ask(`
      <p><b>${songs.length} songs, ${fmt(total)}.</b> One CD holds 79:57.</p>
      <p>Split onto <b>${discs.length} CDs</b>, in order? Each CD becomes its own project (open them from “open…”).</p>
      <p class="dim">Or keep only the first ${discs[0].length} songs (${fmt(discs[0].reduce((n, s) => n + sectors(len(s) || 0), 0) / 75)}); the rest are dropped.</p>`,
      `${discs.length} CDs`, 'first 80 min');
    if (!many) {
      discs.slice(1).flat().forEach((s) => { s.dropped = true; });
      return;
    }
    const base = $('#m-name').value || 'mix', album = $('#m-album').value || base;
    const of = discs.length;
    for (let i = 1; i < of; i++) {
      const name = `${base} (${i + 1} of ${of})`;
      await call('save_project', { name, data: { name, url: $('#m-url').value, album: `${album} ${i + 1}/${of}`, songs: discs[i] } });
    }
    songs = discs[0];
    $('#m-name').value = `${base} (1 of ${of})`;
    $('#m-album').value = `${album} 1/${of}`;
    listProjects();
  }

  $('#m-typed').onclick =() => { $('#m-list-box').hidden = !$('#m-list-box').hidden; };
  $('#m-list-go').onclick = () => {
    songs = $('#m-list').value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [a, ...t] = l.split(' - ');
      return t.length ? { artists: a.trim(), title: t.join(' - ').trim(), ms: null } : { artists: '', title: l, ms: null };
    }).map((s) => ({ ...s, cands: [], pick: 0, status: '' }));
    $('#m-list-box').hidden = true;
    draw();
  };

  // ---------- finding ----------
  // YouTube first, then YouTube Music, then SoundCloud. Stop at the first hit within 3 s.
  async function find(s) {
    const q = `${main(s.artists)} ${s.title}`.trim();
    const t = target(s);
    let all = [];
    for (const src of ['yt', 'ytm', 'sc']) {
      s.busy = src; draw();
      try {
        const hits = await call('search', { q: src === 'yt' ? q + ' audio' : q, src });
        all.push(...hits.filter((h) => !(h.src === 'sc' && h.secs && h.secs <= 31)));   // SoundCloud 30 s previews
      } catch (_) { /* source down: try the next */ }
      if (t === null ? all.length : all.some((h) => h.secs && Math.abs(h.secs - t) <= 3)) break;
    }
    if (t !== null) all.sort((a, b) => Math.abs((a.secs ?? 1e9) - t) - Math.abs((b.secs ?? 1e9) - t));
    s.cands = all.slice(0, 8); s.pick = 0; s.busy = '';
    s.url = s.cands[0]?.url || null; s.status = ''; grade(s);
  }

  // run jobs n at a time
  async function pool(items, n, fn) {
    let next = 0;
    await Promise.all(Array.from({ length: n }, async () => {
      while (next < items.length) { const it = items[next++]; await fn(it); draw(); }
    }));
  }

  $('#m-find').onclick = async () => {
    const todo = songs.filter((s) => !s.dropped && s.status !== 'own' && s.status !== 'found');
    busy(`finding ${todo.length} songs…`);
    await pool(todo, 3, find);
    busy('');
    save(true);
  };

  // ---------- downloading ----------
  $('#m-dl').onclick = async () => {
    const name = projectName();
    if (!name) return;
    const todo = songs.filter((s) => !s.dropped && s.url && !s.wav);
    const chapterGroups = new Map();
    const batches = [];
    for (const s of todo) {
      if (!s.chapter) { batches.push([s]); continue; }
      if (!chapterGroups.has(s.url)) chapterGroups.set(s.url, []);
      chapterGroups.get(s.url).push(s);
    }
    batches.push(...chapterGroups.values());
    busy(`downloading ${todo.length} songs…`);
    await pool(batches, 2, async (batch) => {
      batch.forEach((s) => { s.busy = 'getting'; }); draw();
      try {
        if (batch[0].chapter) {
          const rs = await call('fetch_chapters', {
            project: name,
            src: batch[0].url,
            name: batch[0].video || batch[0].title,
            tracks: batch.map((s) => ({ name: `${main(s.artists)} - ${s.title}`, ...s.chapter })),
          });
          rs.forEach((r, i) => { batch[i].wav = r.wav; batch[i].secs = r.secs; });
        } else {
          const s = batch[0];
          const r = await call('fetch_song', { project: name, src: s.url, name: `${main(s.artists)} - ${s.title}` });
          s.wav = r.wav; s.secs = r.secs;
        }
      } catch (err) {
        batch.forEach((s) => { s.status = 'missing'; s.err = String(err); });
      }
      batch.forEach((s) => { s.busy = ''; });
    });
    busy('');
    const failed = todo.filter((s) => !s.wav);
    if (failed.length) tell(`<p>${failed.length} did not download:</p><p class="dim">${failed.map((s) => esc(s.title) + ': ' + esc((s.err || '').slice(0, 160))).join('<br>')}</p><p>Use “other” or “own” on those rows.</p>`);
    save(true);
  };

  // ---------- projects ----------
  const projectName = () => {
    const n = $('#m-name').value.trim();
    if (!n) tell('Give the project a name first.');
    return n;
  };
  async function save(quiet) {
    const name = $('#m-name').value.trim();
    if (!name) return quiet ? null : tell('Give the project a name first.');
    const data = { name, url: $('#m-url').value, album: $('#m-album').value, songs: songs.map(({ busy, ...s }) => s) };
    await call('save_project', { name, data });
    if (!quiet) busy('saved'), setTimeout(() => busy(''), 1500);
    listProjects();
  }
  $('#m-save').onclick = () => save(false);

  async function listProjects() {
    const names = await call('list_projects');
    $('#m-open').innerHTML = '<option value="">open…</option>' + names.map((n) => `<option>${esc(n)}</option>`).join('');
  }
  // Start over. Saved projects and downloaded files stay on disk.
  $('#m-clear').onclick = async () => {
    if (songs.length && !await ask('<p>Clear the list and start over?</p><p class="dim">Saved projects and downloaded songs stay on disk.</p>', 'clear')) return;
    call('stop');
    songs = [];
    ['#m-name', '#m-url', '#m-album', '#m-list'].forEach((s) => { $(s).value = ''; });
    $('#m-list-box').hidden = true;
    busy('');
    draw();
  };

  $('#m-open').onchange = async (e) => {
    if (!e.target.value) return;
    const d = await call('load_project', { name: e.target.value });
    $('#m-name').value = d.name; $('#m-url').value = d.url || ''; $('#m-album').value = d.album || '';
    songs = d.songs; e.target.value = ''; draw();
  };
  listProjects();

  $('#m-stop').onclick = () => call('stop');
  const busy = (t) => { $('#m-busy').textContent = t; };

  // ---------- burn ----------
  $('#m-burn').onclick = async () => {
    const { kept, over } = fit();
    if (!kept.length) return tell('No songs.');
    if (over) return tell('Too long for one CD. Drop songs until the bar is black.');
    const notReady = kept.filter((s) => !s.wav);
    if (notReady.length) return tell(`${notReady.length} songs are not downloaded yet. Press “download all”, or drop them.`);
    let pf;
    try { pf = await preflight('cd'); } catch (msg) { return tell(esc(msg)); }
    const total = kept.reduce((n, s) => n + sectors(s.secs), 0) / 75;
    const ok = await ask(`
      <p><b>Burn ${kept.length} songs, ${fmt(total)}.</b></p>
      <p class="dim">Disc: ${esc(pf.disc.note)}. A CD-R is written once.</p>
      ${pf.hot !== null ? `<p class="bad">The drive finished a burn ${pf.hot} min ago. A hot drive fails (laser check times out). Let it rest 15 min.</p>` : ''}
      <p>About 5 minutes. Do not close the lid; sleep is blocked.</p>`, 'burn');
    if (!ok) return;
    $('#m-burn').disabled = true;
    openLog('burning music CD');
    try {
      const r = await call('burn_audio', {
        tracks: kept.map((s) => ({ wav: s.wav, title: s.title, artists: s.artists || '' })),
        album: $('#m-album').value || $('#m-name').value,
        cdtext: $('#m-text').checked,
      });
      tell(`<p>${esc(r).replace(/\n/g, '<br>')}</p>`);
    } catch (err) { tell(`<p class="bad">${esc(err)}</p>`); }
    $('#m-burn').disabled = false;
    B.disc();
  };

  draw();
})();
