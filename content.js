// WA Contact Extractor — content script
// Reads WhatsApp Web's local IndexedDB ("model-storage") and returns
// normalized contact + group data to the popup. Nothing leaves the browser.

(() => {
  if (window.__waExtractorLoaded) return;
  window.__waExtractorLoaded = true;

  const DB_NAME = 'model-storage';

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME);
      let existed = true;
      req.onupgradeneeded = () => {
        // DB didn't exist yet — abort so we don't create an empty one.
        existed = false;
        req.transaction.abort();
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        if (!existed) reject(new Error('WhatsApp data not found. Make sure you are logged in to WhatsApp Web.'));
        else reject(req.error || new Error('Could not open WhatsApp database.'));
      };
      req.onblocked = () => reject(new Error('WhatsApp database is blocked. Reload the WhatsApp Web tab and try again.'));
    });
  }

  function getAll(db, storeName) {
    return new Promise((resolve) => {
      if (!db.objectStoreNames.contains(storeName)) return resolve([]);
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  // JIDs come as "15551234567@c.us", "1234567890@lid", "1234-5678@g.us",
  // or occasionally as {user, server} objects. Normalize to a string.
  function jidString(jid) {
    if (!jid) return '';
    if (typeof jid === 'string') return jid;
    if (typeof jid === 'object') {
      const user = jid.user ?? jid._serialized ?? '';
      if (jid._serialized) return jid._serialized;
      if (jid.server) return `${user}@${jid.server}`;
      return String(user);
    }
    return String(jid);
  }

  function phoneFromJid(jid) {
    const s = jidString(jid);
    if (!s.endsWith('@c.us')) return '';
    const digits = s.split('@')[0].replace(/\D/g, '');
    // WhatsApp user JIDs are full international numbers (7–15 digits).
    return digits.length >= 7 && digits.length <= 15 ? digits : '';
  }

  function isGroupJid(jid) {
    return jidString(jid).endsWith('@g.us');
  }

  function normalizeContacts(rawContacts) {
    const byJid = new Map();
    for (const c of rawContacts) {
      if (!c) continue;
      const jid = jidString(c.id);
      if (!jid || jid.includes('@broadcast') || isGroupJid(jid) || jid.endsWith('@newsletter')) continue;

      // Modern WA uses "@lid" ids; the real number then lives in c.phoneNumber.
      let phone = phoneFromJid(jid);
      if (!phone && c.phoneNumber) phone = phoneFromJid(c.phoneNumber);
      if (!phone && jid.endsWith('@lid')) continue; // lid with no known number — unusable

      const name = (c.name || '').trim();
      const pushname = (c.pushname || c.notifyName || '').trim();
      const verifiedName = (c.verifiedName || '').trim();
      if (!phone) continue;

      const entry = {
        jid,
        phone,
        name: name || verifiedName || '',
        pushname,
        isSaved: !!(c.isAddressBookContact || name),
        isBusiness: !!(verifiedName || c.isBusiness),
      };

      // Dedupe by phone; prefer the record that has a saved name.
      const prev = byJid.get(phone);
      if (!prev || (!prev.name && entry.name) || (!prev.isSaved && entry.isSaved)) {
        byJid.set(phone, { ...prev, ...entry });
      }
    }
    return Array.from(byJid.values());
  }

  function normalizeGroups(groupMeta, participantRecords, chats) {
    const groups = new Map();

    const chatNames = new Map();
    for (const ch of chats) {
      const jid = jidString(ch && ch.id);
      if (isGroupJid(jid)) chatNames.set(jid, (ch.name || '').trim());
    }

    for (const g of groupMeta) {
      if (!g) continue;
      const jid = jidString(g.id);
      if (!isGroupJid(jid)) continue;
      const members = [];
      if (Array.isArray(g.participants)) {
        for (const p of g.participants) {
          const pj = jidString(typeof p === 'object' && p !== null ? (p.id ?? p) : p);
          if (pj) members.push(pj);
        }
      }
      groups.set(jid, {
        jid,
        name: (g.subject || '').trim() || chatNames.get(jid) || jid.split('@')[0],
        members,
      });
    }

    // Separate "participant" store: records like { groupId, participants: [jid...] }
    for (const rec of participantRecords) {
      if (!rec) continue;
      const gid = jidString(rec.groupId || rec.id);
      if (!isGroupJid(gid)) continue;
      const members = [];
      const list = rec.participants || rec.members || [];
      if (Array.isArray(list)) {
        for (const p of list) {
          const pj = jidString(typeof p === 'object' && p !== null ? (p.id ?? p) : p);
          if (pj) members.push(pj);
        }
      }
      const existing = groups.get(gid);
      if (existing) {
        if (members.length > existing.members.length) existing.members = members;
      } else {
        groups.set(gid, {
          jid: gid,
          name: chatNames.get(gid) || gid.split('@')[0],
          members,
        });
      }
    }

    // Groups known only from the chat list (no metadata cached yet)
    for (const [jid, name] of chatNames) {
      if (!groups.has(jid)) groups.set(jid, { jid, name: name || jid.split('@')[0], members: [] });
    }

    return Array.from(groups.values())
      .filter((g) => g.name || g.members.length)
      .sort((a, b) => b.members.length - a.members.length);
  }

  // Map "@lid" participant jids to phone numbers using the contact store.
  function buildLidMap(rawContacts) {
    const map = new Map();
    for (const c of rawContacts) {
      if (!c) continue;
      const jid = jidString(c.id);
      if (jid.endsWith('@lid') && c.phoneNumber) {
        const phone = phoneFromJid(c.phoneNumber);
        if (phone) map.set(jid, phone);
      }
    }
    return map;
  }

  async function extract() {
    const db = await openDB();
    try {
      const [rawContacts, groupMeta, participantRecords, chats] = await Promise.all([
        getAll(db, 'contact'),
        getAll(db, 'group-metadata'),
        getAll(db, 'participant'),
        getAll(db, 'chat'),
      ]);

      const contacts = normalizeContacts(rawContacts);
      const groups = normalizeGroups(groupMeta, participantRecords, chats);
      const lidToPhone = Object.fromEntries(buildLidMap(rawContacts));

      // Chats set: which contacts the user actually has a conversation with
      const chatJids = new Set();
      for (const ch of chats) {
        const jid = jidString(ch && ch.id);
        if (jid.endsWith('@c.us')) {
          const phone = phoneFromJid(jid);
          if (phone) chatJids.add(phone);
        } else if (jid.endsWith('@lid') && lidToPhone[jid]) {
          chatJids.add(lidToPhone[jid]);
        }
      }
      for (const c of contacts) c.hasChat = chatJids.has(c.phone);

      return { ok: true, contacts, groups, lidToPhone };
    } finally {
      db.close();
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'WA_EXTRACT') return;
    extract()
      .then((data) => sendResponse(data))
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
    return true; // async response
  });
})();
