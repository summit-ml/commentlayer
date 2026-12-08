// Runs on the join page. The page says hello and we answer that the extension is here; when the visitor
// clicks Join it posts a join request, and we add the layer and answer with the result.
// `v` tells the page this extension can say whether the browser is already on a layer (version 0.1.0 could not).
window.postMessage({ source: 'commentlayer', type: 'present', v: 2 }, '*');
window.addEventListener('message', async e => {
  if (e.source !== window || !e.data || e.data.source !== 'commentlayer-page') return;
  if (e.data.type === 'hello') {
    // With a layer named, also say whether this browser is already on it, so a link to one note can go straight there.
    let member;
    if (e.data.layerId) { try { member = !!(await chrome.runtime.sendMessage({ type: 'isMember', layerId: e.data.layerId })).member; } catch {} }
    window.postMessage({ source: 'commentlayer', type: 'present', v: 2, member }, '*');
    return;
  }
  if (e.data.type !== 'join') return;
  let r;
  const d = e.data;
  // A personal invite also says who it is for (as) and which site it is about (site).
  const msg = d.layerId ? { type: 'joinHosted', layerId: d.layerId, key: d.key, name: d.name, as: d.as, site: d.site } : d.api ? { type: 'addBackend', api: d.api, name: d.name, as: d.as, site: d.site } : { type: 'openSheet', link: d.sheetId, name: d.name };
  try { r = await chrome.runtime.sendMessage(msg); } catch (err) { r = { error: err.message }; }
  window.postMessage({ source: 'commentlayer', type: 'joined', ok: !!(r && r.ok), error: (r && r.error) || 'Could not join.', needsAccess: !!(r && r.needsAccess), layer: r && r.layer ? { name: r.layer.name } : null }, '*');
});
