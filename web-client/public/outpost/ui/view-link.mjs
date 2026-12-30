// Links describe a view of a listing. They never include local media paths,
// private filenames, uploaded pixels, or the contents of someone's library.
export function setViewQuery(changes) {
  const [path, query] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(query);
  for (const [name, value] of Object.entries(changes)) {
    if (value == null || value === '') params.delete(name);
    else params.set(name, String(value));
  }
  const hash = '#' + (path || 'discover') + (params.size ? '?' + params.toString() : '');
  if (hash !== location.hash) history.replaceState(history.state, '', hash);
}

export async function copyViewLink(ctx, button, href = location.href) {
  const url = new URL(href, location.href);
  if (url.origin !== location.origin || url.pathname !== location.pathname || !url.hash) {
    ctx.notify('Open this listing before copying its link.');
    return false;
  }
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  const scope = loopback ? ' This link opens on this computer while Outpost is running.' : '';
  try {
    await navigator.clipboard.writeText(url.href);
    const dialog = button?.closest('dialog[open]');
    if (dialog) {
      dialog.querySelector('.view-link-status')?.remove();
      const label = document.createElement('div');
      label.setAttribute('role','status');
      label.className = 'view-link-status';
      dialog.append(label);
      label.textContent = 'Link copied.' + scope;
      setTimeout(() => label.remove(), 3800);
    } else ctx.notify('Link copied.' + scope);
    return true;
  } catch {
    if (button && !button.isConnected) return false;
    const modal = document.createElement('dialog');
    modal.className = 'view-copy';
    modal.setAttribute('aria-label','Copy link');
    const label = document.createElement('label');
    label.textContent = 'Copy this link';
    const entry = document.createElement('input');
    entry.type = 'url';
    entry.readOnly = true;
    entry.value = url.href;
    entry.addEventListener('click', () => entry.select());
    label.append(entry);
    const hint = document.createElement('p');
    hint.textContent = 'Press ⌘C or Ctrl+C, or use your device’s Copy command.' + scope;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn primary';
    close.textContent = 'Done';
    close.onclick = () => modal.close();
    modal.onclose = () => {
      modal.remove();
      if (button?.isConnected) button.focus({ preventScroll:true });
    };
    modal.append(label, hint, close);
    document.body.append(modal);
    modal.showModal();
    entry.focus();
    entry.select();
    return false;
  }
}
