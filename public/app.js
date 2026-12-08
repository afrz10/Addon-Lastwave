const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const adminUrl = (action, extra = {}) => {
  const query = new URLSearchParams({ action, ...extra });
  return `/api/admin?${query.toString()}`;
};

let healthSnapshot = null;
let toastTimer = null;

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
}

function setMessage(target, message, state = '') {
  const element = typeof target === 'string' ? $(target) : target;
  if (!element) return;
  element.textContent = message;
  if (state) element.dataset.state = state;
  else delete element.dataset.state;
}

async function readResponse(response) {
  let data = {};
  try { data = await response.json(); } catch { /* use a safe generic message */ }
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${response.status}).`);
  return data;
}

async function request(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
  });
  return readResponse(response);
}

function checkLabel(value) {
  const labels = {
    ready: 'Ready', connected: 'Connected', configured: 'Configured', deployed: 'Live', local: 'Local',
    production: 'Production', preview: 'Preview', development: 'Development', pending: 'Pending',
    not_configured: 'Missing', unavailable: 'Unavailable', unknown: 'Unknown',
  };
  return labels[value] || String(value || 'Unknown').replaceAll('_', ' ');
}

function checkState(value) {
  if (['ready', 'connected', 'configured', 'deployed', 'production', 'preview'].includes(value)) return 'ready';
  if (['unavailable', 'not_configured'].includes(value)) return 'error';
  return 'pending';
}

function renderReadiness(data) {
  healthSnapshot = data;
  const checks = data?.checks || {};
  const state = data?.status === 'ready' ? 'ready' : data?.status === 'degraded' ? 'error' : 'checking';
  const chip = $('#system-chip');
  chip.dataset.state = state;
  $('#system-chip-text').textContent = data?.status === 'ready' ? 'All systems ready' : 'Setup required';
  $('#readiness-title').textContent = data?.status === 'ready' ? 'Service checks passed.' : 'Setup is incomplete.';
  const items = [
    ['Database', checks.database || 'unknown'],
    ['Migrations', checks.migrations || 'unknown'],
    ['Admin access', checks.authentication || 'unknown'],
    ['Deployment', data?.deployment || (window.location.hostname.endsWith('vercel.app') ? 'vercel' : 'local')],
  ];
  const grid = $('#check-grid');
  grid.replaceChildren(...items.map(([label, value]) => {
    const row = document.createElement('div');
    row.className = 'check-row';
    row.dataset.state = checkState(value);
    const led = document.createElement('span');
    led.className = 'check-led';
    const name = document.createElement('span');
    name.textContent = label;
    const result = document.createElement('b');
    result.textContent = checkLabel(value);
    row.append(led, name, result);
    return row;
  }));
  const setupText = [];
  if (checks.database !== 'connected') setupText.push('Neon database connection');
  if (checks.migrations !== 'ready') setupText.push('database migrations');
  if (checks.authentication !== 'configured') setupText.push('administrator password hash');
  $('#readiness-note').textContent = setupText.length
    ? `Protected features stay locked until ${setupText.join(', ')} is configured. No demo data or fallback database is used.`
    : 'Database, migrations, and administrator access are configured. Add only media you are authorized to serve.';

  const overviewChecks = $('#overview-checks');
  if (overviewChecks) {
    overviewChecks.replaceChildren(...items.map(([label, value]) => {
      const row = document.createElement('div');
      row.className = 'check-row';
      row.dataset.state = checkState(value);
      const led = document.createElement('span'); led.className = 'check-led';
      const name = document.createElement('span'); name.textContent = label;
      const result = document.createElement('b'); result.textContent = checkLabel(value);
      row.append(led, name, result);
      return row;
    }));
    const status = $('#overview-status');
    status.textContent = data?.status === 'ready' ? 'Ready' : 'Setup required';
    status.dataset.state = data?.status === 'ready' ? 'ready' : 'pending';
  }
}

async function loadHealth() {
  try {
    const response = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' });
    const data = await response.json();
    renderReadiness(data);
    return data;
  } catch {
    const fallback = { status: 'unavailable', checks: { database: 'unavailable', migrations: 'unknown', authentication: 'unknown' } };
    renderReadiness(fallback);
    return fallback;
  }
}

function showDashboard(visible) {
  $('#dashboard').hidden = !visible;
  $('#auth-layout').hidden = visible;
  if (visible) {
    $('#login-form').reset();
    setMessage('#login-message', '');
    loadOverview();
  }
}

function showMetric(id, value) {
  $(id).textContent = new Intl.NumberFormat().format(Number(value || 0));
}

async function loadOverview() {
  await loadHealth();
  try {
    const result = await request(adminUrl('overview'));
    const data = result.overview || {};
    showMetric('#metric-tracks', data.activeTracks);
    showMetric('#metric-tokens', data.activeTokens);
    showMetric('#metric-searches', data.searches30d);
    showMetric('#metric-streams', data.streams30d);
    renderReadiness(healthSnapshot);
  } catch (error) {
    showToast(error.message);
  }
}

function activateView(view) {
  $$('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  $$('[data-panel]').forEach((panel) => { panel.hidden = panel.dataset.panel !== view; });
  const loads = {
    overview: loadOverview,
    catalog: loadCatalog,
    tokens: loadTokens,
    sources: loadProviders,
    usage: loadUsage,
    activity: loadEvents,
  };
  loads[view]?.();
}

function cellText(value, className = '') {
  const span = document.createElement('span');
  if (className) span.className = className;
  span.textContent = value == null || value === '' ? '—' : String(value);
  return span;
}

function addCell(row, value, className = '') {
  const cell = document.createElement('td');
  cell.append(cellText(value, className));
  row.append(cell);
  return cell;
}

function formatDate(value) {
  if (!value) return 'Never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function formatQuality(value) {
  return ({ hi_res: 'Hi-Res', lossless: 'Lossless', high: 'High', atmos: 'Atmos' })[value] || value || '—';
}

function populateSourceSelect(sources) {
  const select = $('#catalog-source-select');
  if (!select) return;
  const current = select.value;
  const enabled = sources.filter((source) => source.enabled && source.rights_confirmed);
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = enabled.length ? 'Select a registered source' : 'Register a permitted source first';
  select.replaceChildren(placeholder, ...enabled.map((source) => {
    const option = document.createElement('option');
    option.value = source.id;
    option.textContent = source.name;
    return option;
  }));
  if (enabled.some((source) => source.id === current)) select.value = current;
}

async function loadCatalog() {
  const body = $('#catalog-rows');
  try {
    const sourceResult = await request(adminUrl('providers'));
    populateSourceSelect(sourceResult.providers || []);
    const result = await request(adminUrl('catalog'));
    const tracks = result.tracks || [];
    if (!tracks.length) {
      body.replaceChildren(emptyRow(5, 'No catalog tracks. Add a rights-confirmed recording to begin.'));
      return;
    }
    body.replaceChildren(...tracks.map((track) => {
      const row = document.createElement('tr');
      const titleCell = document.createElement('td');
      titleCell.append(cellText(track.title, 'cell-title'), cellText(track.artist, 'cell-subtitle'));
      row.append(titleCell);
      const renditionCell = document.createElement('td');
      const renditions = Array.isArray(track.renditions) ? track.renditions : [];
      const availableRendition = renditions.find((item) => item.active && item.sourceEnabled);
      const displayRendition = availableRendition || renditions.find((item) => item.active) || renditions[0];
      renditionCell.append(cellText(displayRendition ? `${formatQuality(displayRendition.quality)} · ${displayRendition.format}` : '—', 'cell-title'));
      if (displayRendition?.sampleRate) renditionCell.append(cellText(`${Number(displayRendition.sampleRate) / 1000} kHz${displayRendition.bitDepth ? ` · ${displayRendition.bitDepth}-bit` : ''}`, 'cell-subtitle'));
      row.append(renditionCell);
      addCell(row, displayRendition?.sourceName || '—');
      const statusCell = document.createElement('td');
      const served = Boolean(track.active && availableRendition);
      const status = document.createElement('span');
      status.className = 'pill';
      status.dataset.state = served ? 'active' : 'disabled';
      status.textContent = served ? 'Active' : !track.active ? 'Disabled' : renditions.some((item) => item.active) ? 'Source off' : 'Unavailable';
      statusCell.append(status);
      row.append(statusCell);
      const actionCell = document.createElement('td');
      if (track.active) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'row-action'; button.textContent = 'Disable';
        button.addEventListener('click', () => disableTrack(track.id, track.title)); actionCell.append(button);
      }
      row.append(actionCell);
      return row;
    }));
  } catch (error) {
    body.replaceChildren(emptyRow(5, error.message));
  }
}

function emptyRow(columnCount, text) {
  const row = document.createElement('tr');
  const cell = document.createElement('td'); cell.colSpan = columnCount; cell.className = 'empty-row'; cell.textContent = text;
  row.append(cell);
  return row;
}

async function disableTrack(id, title) {
  if (!window.confirm(`Disable “${title}” for new searches?`)) return;
  try {
    await request(adminUrl('catalog', { id }), { method: 'DELETE' });
    showToast('Track disabled.');
    await loadCatalog();
  } catch (error) { showToast(error.message); }
}

async function loadTokens() {
  const body = $('#token-rows');
  try {
    const result = await request(adminUrl('tokens'));
    const tokens = result.tokens || [];
    if (!tokens.length) { body.replaceChildren(emptyRow(6, 'No addon keys have been generated.')); return; }
    body.replaceChildren(...tokens.map((token) => {
      const row = document.createElement('tr');
      addCell(row, token.name, 'cell-title');
      addCell(row, `${token.token_prefix}…`);
      addCell(row, formatDate(token.created_at));
      addCell(row, formatDate(token.last_used_at));
      const statusCell = document.createElement('td');
      const status = document.createElement('span'); status.className = 'pill'; status.dataset.state = token.revoked_at ? 'revoked' : 'active'; status.textContent = token.revoked_at ? 'Revoked' : 'Active'; statusCell.append(status); row.append(statusCell);
      const actionCell = document.createElement('td');
      if (!token.revoked_at) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'row-action'; button.textContent = 'Revoke';
        button.addEventListener('click', () => revokeToken(token.id, token.name)); actionCell.append(button);
      }
      row.append(actionCell);
      return row;
    }));
  } catch (error) { body.replaceChildren(emptyRow(6, error.message)); }
}

async function revokeToken(id, name) {
  if (!window.confirm(`Revoke the private addon URL “${name}”? LastWave will receive a 404.`)) return;
  try {
    await request(adminUrl('tokens', { id }), { method: 'DELETE' });
    showToast('Addon URL revoked.');
    await loadTokens();
    await loadOverview();
  } catch (error) { showToast(error.message); }
}

async function loadProviders() {
  const body = $('#provider-rows');
  try {
    const result = await request(adminUrl('providers'));
    const providers = result.providers || [];
    populateSourceSelect(providers);
    if (!providers.length) { body.replaceChildren(emptyRow(7, 'No sources have been registered.')); return; }
    body.replaceChildren(...providers.map((provider) => {
      const row = document.createElement('tr');
      addCell(row, provider.name, 'cell-title');
      const referenceCell = document.createElement('td');
      const reference = document.createElement('a');
      reference.href = provider.authorization_reference_url;
      reference.target = '_blank';
      reference.rel = 'noopener noreferrer';
      reference.className = 'text-link';
      reference.textContent = 'Review ↗';
      referenceCell.append(reference);
      row.append(referenceCell);
      addCell(row, provider.active_tracks);
      addCell(row, provider.active_renditions);
      const statusCell = document.createElement('td');
      const status = document.createElement('span');
      status.className = 'pill';
      status.dataset.state = provider.enabled ? 'active' : 'disabled';
      status.textContent = provider.enabled ? 'Enabled' : 'Disabled';
      statusCell.append(status);
      row.append(statusCell);
      addCell(row, formatDate(provider.last_added));
      const actionCell = document.createElement('td');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'row-action';
      button.textContent = provider.enabled ? 'Disable' : 'Enable';
      button.addEventListener('click', () => toggleProvider(provider.id, provider.name, !provider.enabled));
      actionCell.append(button);
      row.append(actionCell);
      return row;
    }));
  } catch (error) { body.replaceChildren(emptyRow(7, error.message)); }
}

async function toggleProvider(id, name, enabled) {
  const verb = enabled ? 'enable' : 'disable';
  if (!window.confirm(`${enabled ? 'Enable' : 'Disable'} “${name}”? ${enabled ? 'Its active catalog items will become searchable again.' : 'Its items will stop appearing in new searches and streams.'}`)) return;
  try {
    await request(adminUrl('providers', { id }), { method: 'PATCH', body: JSON.stringify({ enabled }) });
    showToast(`Source ${verb}d.`);
    await loadProviders();
    await loadCatalog();
    await loadOverview();
  } catch (error) { showToast(error.message); }
}

async function loadUsage() {
  const body = $('#usage-rows');
  try {
    const result = await request(adminUrl('usage'));
    const days = result.days || [];
    if (!days.length) { body.replaceChildren(emptyRow(3, 'No addon usage recorded in the last 30 days.')); return; }
    body.replaceChildren(...days.map((item) => {
      const row = document.createElement('tr');
      addCell(row, item.day);
      addCell(row, Number(item.searches || 0).toLocaleString());
      addCell(row, Number(item.successful_streams || 0).toLocaleString());
      return row;
    }));
  } catch (error) { body.replaceChildren(emptyRow(3, error.message)); }
}

async function loadEvents() {
  const body = $('#event-rows');
  try {
    const result = await request(adminUrl('events'));
    const events = result.events || [];
    if (!events.length) { body.replaceChildren(emptyRow(4, 'No security events recorded.')); return; }
    body.replaceChildren(...events.map((event) => {
      const row = document.createElement('tr');
      addCell(row, event.event_type, 'cell-title');
      addCell(row, [event.resource_type, event.resource_id].filter(Boolean).join(' · ') || '—');
      const details = event.details && typeof event.details === 'object'
        ? Object.entries(event.details).map(([key, value]) => `${key}: ${String(value)}`).join(' · ')
        : '—';
      addCell(row, details || '—');
      addCell(row, formatDate(event.created_at));
      return row;
    }));
  } catch (error) { body.replaceChildren(emptyRow(4, error.message)); }
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#sign-in-button');
  button.disabled = true;
  setMessage('#login-message', 'Verifying…');
  const password = $('#admin-password').value;
  try {
    await request(adminUrl('login'), { method: 'POST', body: JSON.stringify({ password }) });
    setMessage('#login-message', 'Signed in.', 'success');
    showDashboard(true);
  } catch (error) {
    setMessage('#login-message', error.message, 'error');
  } finally {
    $('#admin-password').value = '';
    button.disabled = false;
  }
});

$('#logout-button').addEventListener('click', async () => {
  try { await request(adminUrl('logout'), { method: 'POST', body: '{}' }); }
  catch (error) { showToast(error.message); }
  showDashboard(false);
  showToast('Signed out.');
});

$$('.nav-item').forEach((button) => button.addEventListener('click', () => activateView(button.dataset.view)));
$$('[data-go]').forEach((button) => button.addEventListener('click', () => activateView(button.dataset.go)));
$$('[data-refresh]').forEach((button) => button.addEventListener('click', loadOverview));
$('#reload-catalog').addEventListener('click', loadCatalog);
$('#reload-tokens').addEventListener('click', loadTokens);
$('#reload-sources').addEventListener('click', loadProviders);
$('#reload-usage').addEventListener('click', loadUsage);
$('#reload-events').addEventListener('click', loadEvents);

$('#quality-select').addEventListener('change', (event) => {
  const defaults = {
    hi_res: { format: 'flac', codec: 'flac', container: 'flac', sampleRate: '96000', bitDepth: '24' },
    lossless: { format: 'flac', codec: 'flac', container: 'flac', sampleRate: '44100', bitDepth: '16' },
    high: { format: 'm4a', codec: 'mp4a.40.2', container: 'mp4', sampleRate: '44100', bitDepth: '' },
    atmos: { format: 'dash', codec: 'eac3-joc', container: 'mp4', sampleRate: '48000', bitDepth: '' },
  }[event.target.value];
  $('#format-select').value = defaults.format;
  $('#catalog-form').elements.codec.value = defaults.codec;
  $('#catalog-form').elements.container.value = defaults.container;
  $('#catalog-form').elements.sampleRate.value = defaults.sampleRate;
  $('#bit-depth-select').value = defaults.bitDepth;
});

$('#source-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const message = $('#source-message');
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  setMessage(message, 'Checking authorization reference…');
  const payload = {
    name: data.get('name'),
    authorizationReferenceUrl: data.get('authorizationReferenceUrl'),
    rightsConfirmed: data.get('rightsConfirmed') === 'on',
  };
  try {
    await request(adminUrl('providers'), { method: 'POST', body: JSON.stringify(payload) });
    form.reset();
    setMessage(message, 'Authorized source registered.', 'success');
    await loadProviders();
    await loadCatalog();
  } catch (error) {
    setMessage(message, error.message, 'error');
  } finally { button.disabled = false; }
});

$('#catalog-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const message = $('#catalog-message');
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  setMessage(message, 'Validating metadata and saving…');
  const payload = {
    title: data.get('title'),
    artist: data.get('artist'),
    album: data.get('album') || null,
    duration: Number(data.get('duration')),
    rightsConfirmed: data.get('rightsConfirmed') === 'on',
    rendition: {
      sourceId: data.get('sourceId'),
      quality: data.get('quality'),
      url: data.get('url'),
      format: data.get('format'),
      codec: data.get('codec'),
      container: data.get('container'),
      sampleRate: Number(data.get('sampleRate')),
      bitDepth: data.get('bitDepth') === '' ? null : Number(data.get('bitDepth')),
      bitrate: data.get('bitrate') === '' ? null : Number(data.get('bitrate')),
    },
  };
  try {
    await request(adminUrl('catalog'), { method: 'POST', body: JSON.stringify(payload) });
    form.reset();
    $('#quality-select').dispatchEvent(new Event('change'));
    setMessage(message, 'Track added to the authorized catalog.', 'success');
    await loadCatalog();
    await loadOverview();
  } catch (error) {
    setMessage(message, error.message, 'error');
  } finally { button.disabled = false; }
});

$('#token-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const message = $('#token-message');
  button.disabled = true;
  setMessage(message, 'Generating a one-time secret…');
  try {
    const result = await request(adminUrl('tokens'), { method: 'POST', body: JSON.stringify({ name: new FormData(form).get('name') }) });
    const url = new URL(result.rootPath, window.location.origin).toString();
    $('#issued-url').textContent = url;
    $('#token-once-card').hidden = false;
    setMessage(message, 'Private URL created. Copy it now.', 'success');
    form.reset();
    await loadTokens();
    await loadOverview();
  } catch (error) { setMessage(message, error.message, 'error'); }
  finally { button.disabled = false; }
});

$('#copy-token-url').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#issued-url').textContent);
    showToast('Private addon root copied.');
  } catch { showToast('Clipboard access was blocked. Select and copy the URL.'); }
});
$('#dismiss-token-url').addEventListener('click', () => {
  $('#issued-url').textContent = '';
  $('#token-once-card').hidden = true;
  setMessage('#token-message', '');
});

async function init() {
  const health = await loadHealth();
  const ready = health?.status === 'ready';
  $('#sign-in-button').disabled = !ready;
  $('#admin-password').disabled = !ready;
  if (!ready) {
    setMessage('#login-message', 'Sign-in stays disabled until all readiness checks pass.');
    return;
  }
  try {
    const session = await request(adminUrl('session'));
    if (session.authenticated) showDashboard(true);
  } catch {
    setMessage('#login-message', 'Could not verify the session. Refresh the page or check service readiness.');
  }
}

init();
