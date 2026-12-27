/** Nome di chi gioca da un altro dispositivo, al posto dei tasti (mai come HTML: arriva dalla rete). */
export function showPlayerName(el: HTMLElement, name: string | null): void {
  const span = document.createElement('span');
  span.className = 'hud-cpu hud-remote';
  span.textContent = name ?? '';
  el.replaceChildren(span);
}
