// A correct pick option's `why` must not name the card's other options: the reason
// of one answer would give the others away.

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const L = "\\p{L}\\p{N}";

/** Regex for an option's text as a whole phrase. `loose` also matches Slovak/Czech
 *  inflected forms ("Hron" → "Hronu", "Tatranky" → "Tatrankách") for candidate lists. */
function phrase(text: string, loose: boolean): RegExp | null {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length || text.trim().length < 3) return null;
  const parts = words.map((w) => {
    if (!loose || !/^\p{L}+$/u.test(w) || w.length < 3) return escape(w);
    const stem = w.length >= 6 ? w.slice(0, -2) : w.length >= 5 ? w.slice(0, -1) : w;
    return `${escape(stem)}[\\p{L}]{0,4}`;
  });
  return new RegExp(`(?<![${L}])${parts.join("\\s+")}(?![${L}])`, "iu");
}

/** Texts of `others` that `why` names (case-insensitive, whole words). */
export function namedOptions(why: string, self: string, others: string[], loose = false): string[] {
  const own = self.toLocaleLowerCase("sk");
  const hits: string[] = [];
  for (const o of others) {
    const lower = o.toLocaleLowerCase("sk");
    if (lower === own) continue;
    // "Bratislava" inside "Bratislava – Petržalka": the option names itself, not another.
    if (own.includes(lower) && phrase(o, false)?.test(self)) continue;
    const re = phrase(o, loose);
    if (re?.test(why)) hits.push(o);
  }
  return hits;
}
