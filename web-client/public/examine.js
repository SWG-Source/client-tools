const $ = id => document.getElementById(id);
const messages = {
  timeout:'The server did not reply. Try again.',
  declined:'The server declined this request.',
  expired:'These actions have expired. Open the target menu again.',
  busy:'A previous request is still pending. Try again shortly.',
  unavailable:'Attributes are unavailable. Try again.',
};

// Treat every game-provided name and attribute as plain text.
export function inspector({ ui, close, retry }) {
  const panel = $('inspector'), rows = $('inspect-rows'), note = $('inspect-status');
  const refresh = $('inspect-refresh');
  ui($('inspect-close'),'click',close);
  ui(refresh,'click',retry);
  function row(key, value) {
    if (value == null || value === '') return;
    const term=document.createElement('dt'), detail=document.createElement('dd');
    term.textContent=key;
    detail.textContent=value;
    rows.append(term,detail);
  }
  return {
    get open() { return !panel.hidden; },
    hide() { panel.hidden=true; rows.replaceChildren(); },
    show(item) {
      if (!item || typeof item !== 'object') return;
      panel.hidden=false;
      $('inspect-name').textContent=item.name ?? '';
      $('inspect-description').textContent=item.description || '';
      rows.replaceChildren();
      row('Type',item.category);
      row('Title',item.title);
      row('Level',item.level);
      row('Condition',item.condition);
      row('Location',item.location);
      note.textContent='Requesting attributes…';
      refresh.disabled=true;
      refresh.textContent='Refresh';
      $('inspect-close').focus({preventScroll:true});
    },
    update(result) {
      if (!result || typeof result !== 'object') return;
      const { status } = result;
      refresh.disabled=false;
      if (status === 'live' || status === 'preview') {
        const list=Array.isArray(result.rows)?result.rows:[];
        for (const entry of list) if (Array.isArray(entry)) row(entry[0],entry[1]);
        note.textContent=status === 'preview' ? 'Offline preview' : list.length ?
          'Server attributes' : 'No additional attributes returned.';
      } else {
        note.textContent=Object.hasOwn(messages,status)?messages[status]:messages.unavailable;
        refresh.textContent='Retry';
      }
    },
  };
}
