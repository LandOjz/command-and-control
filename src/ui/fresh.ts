/**
 * Keeps an open page on the newest version of the game.
 *
 * Code never changes under a mission. Between missions, on the globe or the list of
 * battlegrounds, a page that has gone old loads itself again and comes back to where it was.
 */
const KEY = 'overwatch.reopen';

const ask = async (): Promise<string> => {
  try {
    const r = await fetch('/api/version', { cache: 'no-store' });
    const text = r.ok ? await r.text() : '';
    return /^\d+$/.test(text) ? text : '';
  } catch { return ''; }
};

const mine = ask();

/** Load the new version, if there is one and nobody has started a mission meanwhile. Otherwise do the other thing. */
export async function freshen(back: 'home' | 'yards', idle: () => boolean, else_?: () => void): Promise<void> {
  // Whatever was just recorded is saved first.
  if (!else_) await new Promise((r) => setTimeout(r, 900));
  const [was, now] = await Promise.all([mine, ask()]);
  if (!was || !now || was === now || !idle()) { else_?.(); return; }
  try { sessionStorage.setItem(KEY, back); } catch { /* it opens on the globe instead */ }
  location.reload();
}

/** The screen the last version was on when it made way for this one. */
export function reopened(): string {
  try {
    const back = sessionStorage.getItem(KEY) ?? '';
    sessionStorage.removeItem(KEY);
    return back;
  } catch { return ''; }
}
