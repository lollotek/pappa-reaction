/** Nome di chi gioca da un altro dispositivo, al posto dei tasti (mai come HTML: arriva dalla rete). */
export function showPlayerName(el: HTMLElement, name: string | null, player: number): void {
  const span = document.createElement('span');
  span.className = 'hud-cpu hud-remote';
  span.dataset.player = String(player);
  span.dataset.name = name ?? '';
  span.textContent = name ?? '';
  el.replaceChildren(span);
}

/** Accanto al nome di chi è assente si vede che per ora gioca una CPU. */
export function markAway(root: HTMLElement, away: readonly number[]): void {
  for (const el of root.querySelectorAll<HTMLElement>('.hud-remote')) {
    const name = el.dataset.name ?? '';
    const text = away.includes(Number(el.dataset.player)) ? `CPU per ${name}` : name;
    if (el.textContent !== text) el.textContent = text;
  }
}
