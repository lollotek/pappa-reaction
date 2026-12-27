/**
 * Pulsanti della classifica finale. In rete la rivincita la decide chi ospita;
 * gli altri possono solo aspettarla o uscire.
 */
export function finalActionsHtml(role?: 'host' | 'guest'): string {
  const rematch =
    role === 'guest'
      ? '<span class="hud-final-wait">La rivincita la avvia chi ospita</span>'
      : '<button type="button" data-final="rematch">Rivincita <kbd class="kbd-only">INVIO</kbd></button>';
  const menu = role === 'guest' ? 'Esci' : role === 'host' ? 'Stanza' : 'Menu';
  return `<div class="hud-final-actions">
        ${rematch}
        <button type="button" data-final="menu">${menu} <kbd class="kbd-only">ESC</kbd></button>
      </div>`;
}
