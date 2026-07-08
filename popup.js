// WA Contact Extractor — popup controller.

const MAX_RENDER = 500; // cap DOM rows for performance; export uses full set

const el = (id) => document.getElementById(id);
const state = {
  contacts: [],
  groups: [],
  lidToPhone: {},
  source: 'all',              // 'all' | 'saved' | 'chats' | 'groups'
  selectedGroups: new Set(),  // group jids checked in the group picker
  selected: new Set(),        // phone numbers currently checked
  filtered: [],               // contacts after search/country/saved filters
};

// phone -> [{ jid, name }] : which groups each phone belongs to.
const phoneToGroups = new Map();

function setStatus(text) { el('status').textContent = text; }

function showConnect(msg) {
  el('connectMsg').textContent = msg;
  el('connectView').classList.remove('hidden');
  el('mainView').classList.add('hidden');
  setStatus('Not connected');
}

async function getWaTab() {
  const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  return tabs && tabs.length ? tabs[0] : null;
}

async function extract() {
  setStatus('Reading…');
  const tab = await getWaTab();
  if (!tab) {
    showConnect("WhatsApp Web isn't open in any tab.");
    return;
  }

  // Ensure the content script is present (it may not be if the tab
  // was open before the extension was installed/reloaded).
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  } catch (e) {
    showConnect('Cannot access the WhatsApp tab. Reload it and reopen this popup.');
    return;
  }

  let resp;
  try {
    resp = await chrome.tabs.sendMessage(tab.id, { type: 'WA_EXTRACT' });
  } catch (e) {
    showConnect('No response from WhatsApp Web. Reload the tab and try again.');
    return;
  }

  if (!resp || !resp.ok) {
    showConnect((resp && resp.error) || 'Extraction failed.');
    return;
  }

  state.contacts = resp.contacts || [];
  state.groups = resp.groups || [];
  state.lidToPhone = resp.lidToPhone || {};

  // Annotate contacts with country once.
  for (const c of state.contacts) {
    const info = countryForPhone(c.phone);
    c.country = info.name;
    c.countryCode = info.code;
  }

  // Build phone -> groups membership map.
  phoneToGroups.clear();
  for (const g of state.groups) {
    for (const mjid of g.members) {
      const phone = memberPhone(mjid);
      if (!phone) continue;
      let arr = phoneToGroups.get(phone);
      if (!arr) { arr = []; phoneToGroups.set(phone, arr); }
      if (!arr.some((x) => x.jid === g.jid)) arr.push({ jid: g.jid, name: g.name });
    }
  }

  el('connectView').classList.add('hidden');
  el('mainView').classList.remove('hidden');
  setStatus(`${state.contacts.length} contacts · ${state.groups.length} groups`);

  buildSourceOptions();
  buildCountryOptions();
  applyFilters();
}

function groupsWithMembers() {
  return state.groups.filter((g) => g.members.length);
}

function buildSourceOptions() {
  const sel = el('sourceSelect');
  const savedCount = state.contacts.filter((c) => c.isSaved).length;
  const chatCount = state.contacts.filter((c) => c.hasChat).length;
  const groupCount = groupsWithMembers().length;
  let html =
    `<option value="all">All contacts (${state.contacts.length})</option>` +
    `<option value="saved">Saved contacts (${savedCount})</option>` +
    `<option value="chats">My chats (${chatCount})</option>`;
  if (groupCount) {
    html += `<option value="groups">Group members (${groupCount} ${groupCount === 1 ? 'group' : 'groups'})</option>`;
  }
  sel.innerHTML = html;
  sel.value = 'all';
  state.source = 'all';
  el('groupPicker').classList.add('hidden');
}

// Resolve a group-member jid to a phone number, if known.
function memberPhone(mjid) {
  if (!mjid) return '';
  if (mjid.endsWith('@c.us')) {
    const d = mjid.split('@')[0].replace(/\D/g, '');
    return d.length >= 7 && d.length <= 15 ? d : '';
  }
  if (mjid.endsWith('@lid')) return state.lidToPhone[mjid] || '';
  return '';
}

// Render the searchable, multi-select group list.
function renderGroupPicker() {
  const q = el('groupSearch').value.trim().toLowerCase();
  const all = groupsWithMembers();
  const visible = q ? all.filter((g) => g.name.toLowerCase().includes(q)) : all;
  const list = el('groupList');

  if (!visible.length) {
    list.innerHTML = `<div class="empty">No groups match.</div>`;
  } else {
    const frag = document.createDocumentFragment();
    for (const g of visible) {
      const item = document.createElement('label');
      item.className = 'group-item';
      const checked = state.selectedGroups.has(g.jid) ? 'checked' : '';
      item.innerHTML =
        `<input type="checkbox" data-jid="${escapeHtml(g.jid)}" ${checked}>` +
        `<span class="g-name">${escapeHtml(g.name)}</span>` +
        `<span class="g-count">${g.members.length}</span>`;
      frag.appendChild(item);
    }
    list.innerHTML = '';
    list.appendChild(frag);
  }

  const allVisibleSelected = visible.length > 0 && visible.every((g) => state.selectedGroups.has(g.jid));
  el('groupSelectAll').checked = allVisibleSelected;
  el('groupSelCount').textContent = `${state.selectedGroups.size} selected`;
}

// The pool of contacts implied by the selected source.
function sourcePool() {
  if (state.source === 'saved') return state.contacts.filter((c) => c.isSaved);
  if (state.source === 'chats') return state.contacts.filter((c) => c.hasChat);
  if (state.source === 'groups') {
    if (!state.selectedGroups.size) return [];
    const byPhone = new Map(state.contacts.map((c) => [c.phone, c]));
    const out = [];
    const seen = new Set();
    for (const jid of state.selectedGroups) {
      const group = state.groups.find((g) => g.jid === jid);
      if (!group) continue;
      for (const mjid of group.members) {
        const phone = memberPhone(mjid);
        if (!phone || seen.has(phone)) continue;
        seen.add(phone);
        out.push(byPhone.get(phone) || makeBareContact(phone));
      }
    }
    return out;
  }
  return state.contacts; // 'all'
}

// Group names to attach to a contact in exports/rows, given the current source.
// In group mode: only the selected groups the contact belongs to.
// Otherwise: every group the contact belongs to.
function contactGroupNames(phone) {
  let gs = phoneToGroups.get(phone) || [];
  if (state.source === 'groups' && state.selectedGroups.size) {
    gs = gs.filter((g) => state.selectedGroups.has(g.jid));
  }
  return gs.map((g) => g.name);
}

function makeBareContact(phone) {
  const info = countryForPhone(phone);
  return {
    jid: `${phone}@c.us`, phone, name: '', pushname: '',
    isSaved: false, isBusiness: false, hasChat: false,
    country: info.name, countryCode: info.code,
  };
}

function buildCountryOptions() {
  const counts = new Map();
  for (const c of state.contacts) counts.set(c.country, (counts.get(c.country) || 0) + 1);
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  let html = `<option value="">All countries</option>`;
  for (const [name, n] of sorted) html += `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${n})</option>`;
  el('countrySelect').innerHTML = html;
}

function applyFilters() {
  const q = el('searchInput').value.trim().toLowerCase();
  const country = el('countrySelect').value;
  const savedOnly = el('savedOnly').checked;

  let pool = sourcePool();
  if (savedOnly) pool = pool.filter((c) => c.isSaved);
  if (country) pool = pool.filter((c) => c.country === country);
  if (q) {
    pool = pool.filter((c) =>
      c.phone.includes(q) ||
      (c.name && c.name.toLowerCase().includes(q)) ||
      (c.pushname && c.pushname.toLowerCase().includes(q)));
  }

  state.filtered = pool;
  // Default: everything currently visible is selected.
  state.selected = new Set(pool.map((c) => c.phone));
  render();
}

function render() {
  const list = el('list');
  const rows = state.filtered;
  el('countLabel').textContent = `${rows.length} ${rows.length === 1 ? 'contact' : 'contacts'}`;
  el('selectAll').checked = rows.length > 0 && state.selected.size === rows.length;
  updateExportCount();

  if (!rows.length) {
    const msg = state.source === 'groups' && !state.selectedGroups.size
      ? 'Select one or more groups above to load their members.'
      : 'No contacts match these filters.';
    list.innerHTML = `<div class="empty">${msg}</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  const shown = rows.slice(0, MAX_RENDER);
  for (const c of shown) {
    const row = document.createElement('div');
    row.className = 'row';
    const checked = state.selected.has(c.phone) ? 'checked' : '';
    const nameHtml = c.name
      ? escapeHtml(c.name)
      : (c.pushname ? `<span class="push">~ ${escapeHtml(c.pushname)}</span>` : `<span class="push">Unknown</span>`);
    const badge = c.isBusiness
      ? `<span class="badge">Business</span>`
      : (c.isSaved ? `<span class="badge saved">Saved</span>` : '');
    const gnames = contactGroupNames(c.phone);
    const groupsHtml = gnames.length ? `<div class="groups" title="${escapeHtml(gnames.join(', '))}">${escapeHtml(gnames.join(', '))}</div>` : '';
    row.innerHTML =
      `<input type="checkbox" data-phone="${c.phone}" ${checked}>` +
      `<div class="info"><div class="name">${nameHtml}</div>` +
      `<div class="phone">+${c.phone} · ${escapeHtml(c.country)}</div>${groupsHtml}</div>` +
      badge;
    frag.appendChild(row);
  }
  list.innerHTML = '';
  list.appendChild(frag);
  if (rows.length > MAX_RENDER) {
    const note = document.createElement('div');
    note.className = 'truncated-note';
    note.textContent = `Showing first ${MAX_RENDER} of ${rows.length}. All ${rows.length} are selected and will be exported.`;
    list.appendChild(note);
  }
}

function updateExportCount() {
  const n = state.selected.size;
  el('exportCount').textContent = n;
  el('countLabel').textContent = `${state.filtered.length} ${state.filtered.length === 1 ? 'contact' : 'contacts'}`;
}

function selectedContacts() {
  return state.filtered.filter((c) => state.selected.has(c.phone));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

// ---- Exports ----------------------------------------------------------

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function sanitize(s) {
  return String(s).replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}

function baseName() {
  let label;
  if (state.source === 'groups') {
    if (state.selectedGroups.size === 1) {
      const jid = [...state.selectedGroups][0];
      const g = state.groups.find((x) => x.jid === jid);
      label = 'group_' + sanitize(g ? g.name : 'group');
    } else {
      label = `${state.selectedGroups.size}_groups`;
    }
  } else {
    const src = el('sourceSelect');
    label = sanitize(src.options[src.selectedIndex].text.replace(/\s*\(\d.*\)\s*$/, ''));
  }
  return `wa-contacts_${label || 'export'}_${stamp()}`;
}

function rowsForExport(contacts) {
  const header = ['Name', 'Phone', 'Push Name', 'Country', 'Country Code', 'Saved', 'Business', 'Groups'];
  const body = contacts.map((c) => [
    c.name || '', '+' + c.phone, c.pushname || '', c.country || '',
    c.countryCode || '', c.isSaved ? 'Yes' : 'No', c.isBusiness ? 'Yes' : 'No',
    contactGroupNames(c.phone).join('; '),
  ]);
  return [header, ...body];
}

function exportCsv() {
  const contacts = selectedContacts();
  if (!guard(contacts)) return;
  const rows = rowsForExport(contacts);
  const esc = (v) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = '﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n');
  download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), baseName() + '.csv');
}

function exportJson() {
  const contacts = selectedContacts();
  if (!guard(contacts)) return;
  const data = contacts.map((c) => ({
    name: c.name || null, phone: c.phone, pushName: c.pushname || null,
    country: c.country, countryCode: c.countryCode,
    isSaved: c.isSaved, isBusiness: c.isBusiness,
    groups: contactGroupNames(c.phone),
  }));
  download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), baseName() + '.json');
}

function exportVcf() {
  const contacts = selectedContacts();
  if (!guard(contacts)) return;
  const cards = contacts.map((c) => {
    const fn = c.name || c.pushname || ('+' + c.phone);
    const gnames = contactGroupNames(c.phone);
    // CATEGORIES is a comma-separated list; neutralize commas inside names.
    const categories = gnames
      .map((n) => n.replace(/([;\\])/g, '\\$1').replace(/,/g, ' '))
      .join(',');
    return [
      'BEGIN:VCARD', 'VERSION:3.0',
      `FN:${vesc(fn)}`,
      `TEL;TYPE=CELL:+${c.phone}`,
      categories ? `CATEGORIES:${categories}` : '',
      c.isBusiness ? 'NOTE:WhatsApp Business' : '',
      'END:VCARD',
    ].filter(Boolean).join('\r\n');
  });
  download(new Blob([cards.join('\r\n') + '\r\n'], { type: 'text/vcard;charset=utf-8' }), baseName() + '.vcf');
}

function vesc(s) { return String(s).replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n'); }

function exportXlsx() {
  const contacts = selectedContacts();
  if (!guard(contacts)) return;
  const blob = XlsxWriter.make(rowsForExport(contacts));
  download(blob, baseName() + '.xlsx');
}

function guard(contacts) {
  if (!contacts.length) {
    setStatus('Nothing selected to export');
    return false;
  }
  setStatus(`Exported ${contacts.length} contacts`);
  return true;
}

// ---- Events -----------------------------------------------------------

el('refreshBtn').addEventListener('click', extract);
el('openWaBtn').addEventListener('click', async () => {
  await chrome.tabs.create({ url: 'https://web.whatsapp.com/' });
  window.close();
});
el('sourceSelect').addEventListener('change', (e) => {
  state.source = e.target.value;
  const isGroups = state.source === 'groups';
  el('groupPicker').classList.toggle('hidden', !isGroups);
  if (isGroups) renderGroupPicker();
  applyFilters();
});

el('groupSearch').addEventListener('input', renderGroupPicker);

el('groupList').addEventListener('change', (e) => {
  const cb = e.target;
  if (cb.tagName !== 'INPUT' || !cb.dataset.jid) return;
  if (cb.checked) state.selectedGroups.add(cb.dataset.jid);
  else state.selectedGroups.delete(cb.dataset.jid);
  el('groupSelCount').textContent = `${state.selectedGroups.size} selected`;
  // Keep the "select all" box in sync with what's visible.
  const q = el('groupSearch').value.trim().toLowerCase();
  const visible = groupsWithMembers().filter((g) => !q || g.name.toLowerCase().includes(q));
  el('groupSelectAll').checked = visible.length > 0 && visible.every((g) => state.selectedGroups.has(g.jid));
  applyFilters();
});

el('groupSelectAll').addEventListener('change', (e) => {
  const q = el('groupSearch').value.trim().toLowerCase();
  const visible = groupsWithMembers().filter((g) => !q || g.name.toLowerCase().includes(q));
  for (const g of visible) {
    if (e.target.checked) state.selectedGroups.add(g.jid);
    else state.selectedGroups.delete(g.jid);
  }
  renderGroupPicker();
  applyFilters();
});
el('searchInput').addEventListener('input', applyFilters);
el('countrySelect').addEventListener('change', applyFilters);
el('savedOnly').addEventListener('change', applyFilters);

el('selectAll').addEventListener('change', (e) => {
  if (e.target.checked) state.selected = new Set(state.filtered.map((c) => c.phone));
  else state.selected = new Set();
  render();
});

el('list').addEventListener('change', (e) => {
  const cb = e.target;
  if (cb.tagName !== 'INPUT' || !cb.dataset.phone) return;
  if (cb.checked) state.selected.add(cb.dataset.phone);
  else state.selected.delete(cb.dataset.phone);
  el('selectAll').checked = state.selected.size === state.filtered.length;
  updateExportCount();
});

el('exportCsv').addEventListener('click', exportCsv);
el('exportJson').addEventListener('click', exportJson);
el('exportVcf').addEventListener('click', exportVcf);
el('exportXlsx').addEventListener('click', exportXlsx);

extract();
