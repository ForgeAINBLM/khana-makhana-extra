// Gives the three pages the storage, login and photo tools they were written for, backed by this site's own server.
(() => {
  if (location.pathname.startsWith('/panel') && window.top === window) return location.replace('/');
  const call = async (path, body) => {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'Try again.'), { code: j.code || 'unavailable', status: r.status }); return j;
  };
  const me = fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('offline'); return r.json() });
  me.catch(() => {});
  const subs = new Set(); let rev = null, boss = false, busy = null, again = false, timer;
  const snapD = (id, d) => ({ id, exists: d != null, data: () => d ?? undefined, metadata: { fromCache: false } });
  const give = (s, a) => {
    if (a.e) { if (s.last !== 'e') { s.last = 'e'; s.err?.({ code: a.e }) } return }
    const k = JSON.stringify(a.d); if (k === s.last) return; s.last = k;
    s.fn(s.doc ? snapD(s.id, a.d) : { docs: a.d.map(x => snapD(x.id, x.d)), size: a.d.length, metadata: { fromCache: false } });
  };
  // Asks only "has anything changed?" most of the time; the server answers with data only when it has.
  function sync(full) {
    if (full) rev = null; if (busy) { again = true; return busy }
    return busy = (async () => {
      await me; do { again = false; const L = [...subs]; if (!L.length) break; const j = await call('/api/sync', { rev, boss, q: L.map(s => s.q) });
        if (boss && j.boss === false) { try { sessionStorage.removeItem('mk-in') } catch {} (window.top === window ? window : top).location.reload(); return }
        if (!j.same) { rev = j.rev; L.forEach((s, i) => { try { give(s, j.r[i]) } catch (e) { console.warn(e) } }) } } while (again);
    })().catch(e => console.warn(e)).finally(() => { busy = null });
  }
  const wait = () => { clearTimeout(timer); timer = setTimeout(async () => { if (!document.hidden && subs.size) await sync(); wait() }, boss ? 8000 : 30000) };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && subs.size) sync() });
  const listen = s => { subs.add(s); rev = null; setTimeout(() => sync(true), 0); return () => subs.delete(s) };
  const send = async (op, p, d) => { await call('/api/write', { op, p, d }); await sync(true) };
  const doc = p => { const id = p.split('/').pop(); return { id, path: p, set: d => send('set', p, d), update: d => send('update', p, d), delete: () => send('delete', p),
    async get() { const a = (await call('/api/sync', { q: [{ p }] })).r[0]; if (a.e) throw Object.assign(new Error(a.e), { code: a.e }); return snapD(id, a.d) },
    onSnapshot: (fn, err) => listen({ q: { p }, doc: 1, id, fn, err }) } };
  const collection = p => { const q = { p }, o = { orderBy(k) { q.by = k; return o }, limit(n) { q.n = n; return o }, onSnapshot: (fn, err) => listen({ q, fn, err }) }; return o };
  const shrink = async f => { const b = await createImageBitmap(f), k = Math.min(1, 900 / Math.max(b.width, b.height)), c = document.createElement('canvas'); c.width = Math.round(b.width * k); c.height = Math.round(b.height * k); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(b, 0, 0, c.width, c.height); return new Promise((ok, no) => c.toBlob(r => r ? ok(r) : no(new Error('Try another photo.')), 'image/jpeg', .85)) };
  const kit = {
    db: { doc, collection },
    user: { id: async () => (await me).id, canEdit: async () => { boss = !!(await me).boss; wait(); return boss } },
    downloads: { async save({ filename, data }) { const a = document.createElement('a'), u = URL.createObjectURL(new Blob([data], { type: 'text/csv;charset=utf-8' })); a.href = u; a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000) } },
    assets: { async upload(f) { let b; try { b = await shrink(f) } catch { throw new Error('That photo can’t be read. Choose a JPG or PNG.') } const r = await fetch('/api/photo', { method: 'POST', credentials: 'same-origin', body: b }), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Upload failed. Try again.'); return j } },
    // The admin app shows the shop's own admin panel inside itself.
    embed: { input: () => window.top !== window && location.pathname.startsWith('/panel') ? { panel: 'admin' } : null, onInput() {}, emit: m => parent.postMessage({ km: m }, location.origin),
      async render(el) { const f = document.createElement('iframe'); f.src = '/panel'; f.title = 'Khana Makhana admin panel'; f.style.cssText = 'border:0;width:100%;height:100%;display:block'; let h; const on = e => { if (e.source === f.contentWindow && e.origin === location.origin && e.data?.km) h?.(e.data.km) }; addEventListener('message', on); el.replaceChildren(f); return { status: 'live', onStatus() {}, onMessage: x => h = x, remove() { removeEventListener('message', on); f.remove() } } } },
  };
  me.then(j => { km.pay = j.pay || '' }, () => {});
  const script = src => new Promise((ok, no) => { const t = document.createElement('script'); t.src = src; t.onload = ok; t.onerror = () => { t.remove(); no(new Error('The payment page didn’t open. Try again.')) }; document.head.append(t) });
  // Opens the connected gateway's own payment window over the shop, then asks our server whether the money arrived.
  async function payGo(id) {
    const j = await call('/api/pay/start', { id }), check = async x => { const s = (await call('/api/pay/check', { id, ...x })).s; sync(true); return s };
    if (j.s) { sync(true); return j.s }
    if (j.via === 'razorpay') { if (!window.Razorpay) await script('https://checkout.razorpay.com/v1/checkout.js'); return new Promise((ok, no) => new window.Razorpay({ key: j.key, order_id: j.order_id, amount: j.amount, currency: j.currency, name: j.name, description: j.description, handler: r => check(r).then(ok, no), modal: { ondismiss: () => ok('closed') } }).open()) }
    if (j.via === 'phonepe') { if (!window.PhonePeCheckout) await script('https://mercury.phonepe.com/web/bundle/checkout.js'); return new Promise((ok, no) => window.PhonePeCheckout.transact({ tokenUrl: j.url, type: 'IFRAME', callback: r => r === 'USER_CANCEL' ? ok('closed') : check().then(ok, no) })) }
    throw new Error('The payment page didn’t open. Try again.');
  }
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); km.prompt = e });
  if ('serviceWorker' in navigator && window.KM_APP) navigator.serviceWorker.register('/sw.js').catch(() => {});
  window.claude = { use: async n => kit[n] || null };
  window.km = { pay: '', payGo, async install() { const p = km.prompt; km.prompt = null; await p.prompt() }, login: (email, password) => call('/api/login', { email, password }).then(j => { if (j.go) location.href = j.go; return '' }, e => e.status === 401 ? 'No account matches that email and password.' : e.message), pass: p => call('/api/pass', { pass: p }).then(() => true, () => false), logout: () => call('/api/logout').catch(() => {}) };
})();
