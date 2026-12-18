'use strict';

const { fetchTab, send } = require('./_lib');

// Tab "Whatsapp": Party | Whatsapp 1 | ... | Whatsapp 10
const MAX_NUMBERS = 10;
const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

module.exports = async function handler(req, res) {
  try {
    const table = await fetchTab('Whatsapp');
    const byName = new Map();

    table.slice(1).forEach((r) => {
      const name = clean(r[0]);
      if (!name) return;

      const numbers = r.slice(1, 1 + MAX_NUMBERS).map(clean).filter(Boolean);
      const key = name.toUpperCase();
      const entry = byName.get(key) || { n: name, p: [] };

      numbers.forEach((n) => { if (entry.p.indexOf(n) === -1) entry.p.push(n); });
      byName.set(key, entry);
    });

    send(
      res, 200,
      { items: Array.from(byName.values()).filter((e) => e.p.length), fetchedAt: Date.now() },
      'public, s-maxage=60, stale-while-revalidate=300'
    );
  } catch (error) {
    send(res, 502, { error: error.message || String(error) });
  }
};
