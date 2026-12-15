// Shared bits for both tabs: calling Rust, the confirm box, the drive line, the burn log, safety checks.
const B = (() => {
  const call = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  // tabs
  document.querySelectorAll('nav a').forEach((a) => a.onclick = (e) => {
    e.preventDefault();
    document.querySelectorAll('nav a, .tab').forEach((x) => x.classList.remove('on'));
    a.classList.add('on');
    $('#' + a.dataset.tab).classList.add('on');
  });

  // confirm box. html = body; resolves true on go.
  function ask(html, yes = 'go', no = 'cancel') {
    const d = $('#ask');
    $('#ask-body').innerHTML = html;
    $('#ask-yes').textContent = yes;
    $('#ask-no').textContent = no;
    d.showModal();
    return new Promise((res) => {
      $('#ask-yes').onclick = () => { d.close(); res(true); };
      $('#ask-no').onclick = () => { d.close(); res(false); };
      d.oncancel = () => res(false);
    });
  }
  const tell = (html) => ask(html, 'ok');

  // drive line
  let lastDisc = null;
  async function disc() {
    $('#drive').textContent = 'drive: checking…';
    lastDisc = await call('disc_info');
    $('#drive').textContent = 'drive: ' + lastDisc.note;
    return lastDisc;
  }
  $('#drive-check').onclick = (e) => { e.preventDefault(); disc(); };

  // burn log
  const logBody = $('#log-body');
  window.__TAURI__.event.listen('log', (e) => {
    logBody.textContent += e.payload + '\n';
    if (logBody.textContent.length > 200000) logBody.textContent = logBody.textContent.slice(-100000);
    logBody.scrollTop = logBody.scrollHeight;
  });
  function openLog(title) { $('#log-title').textContent = title; logBody.textContent = ''; $('#log').hidden = false; }
  $('#log-close').onclick = (e) => { e.preventDefault(); $('#log').hidden = true; };

  // Before any burn: right kind of blank disc, drive rested. Throws a plain sentence when not.
  // want: 'cd' or 'dvd'. needMid: DVD media ID the preset was tuned on.
  async function preflight(want, needMid) {
    const d = await disc();
    if (d.kind === 'nodrive') throw 'The drive is not plugged in.';
    if (d.kind === 'none') throw 'No disc in the drive.';
    if (d.kind !== want) throw `This needs a ${want.toUpperCase()}. The drive has: ${d.note}.`;
    if (!d.blank) throw `The disc is not blank (${d.note}). Never resume a failed disc. Put a new blank in.`;
    if (needMid && !d.mid.includes(needMid)) throw `The DVD preset only fits ${needMid}. This disc is ${d.mid || 'unknown'}.`;
    const rest = await call('rest_secs');
    return { disc: d, hot: rest !== null && rest < 15 * 60 ? Math.round(rest / 60) : null };
  }

  const fmt = (secs) => { secs = Math.floor(secs + 1e-9); return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`; };

  return { call, $, esc, ask, tell, disc, openLog, preflight, fmt };
})();
