// Self-contained example. This module has no network or account dependency.
// Its output uses the same window, revision and close events as live play.
export function previewDialogues(emit) {
  let serial=0, panel, step, speaker, pass='', draft='';
  const button=(label,event=0,role='ok')=>({label,event,role});
  const cancel=button('Cancel',1,'cancel');
  function show(next,fields) {
    step=next;
    const slot=fields.layout==='conversation'?'npc':'terminal';
    panel={type:'window',slot,token:++serial,rows:[],selected:-1,buttons:[],...fields};
    emit(panel);
  }
  function close() {
    const slot=panel.slot;
    panel=undefined;
    step=undefined;
    speaker=undefined;
    draft='';
    emit({type:'windowClose',slot});
  }
  function talk(title,prompt,choices=[]) {
    show('talk',{layout:'conversation',speaker,title,prompt,choices,final:!choices.length});
  }
  function directory(selected=-1) {
    const details=['Register a callsign for the east checkpoint.','Check the next departure from the east platform.',
      'Find the checkpoint and the passenger lift.'];
    show('directory',{layout:'list',title:'Station services',change:2,list:true,selected,resetRow:true,
      prompt:(Number.isInteger(selected) && selected>=0 && selected<details.length ? details[selected] : undefined) || 'Select a service at the east concourse.',
      rows:[pass?'Replace visitor pass':'Request a visitor pass','Shuttle departures','Station directory'],
      buttons:[cancel,button('Continue')]});
  }
  return function act(action,name) {
    if (!action || typeof action !== 'object') throw new Error('invalidResponse');
    if (!panel) {
      if (action.kind==='converse') {
        speaker={id:action.id,life:action.life};
        const greeting=action.id==='watch' ? 'I’m on checkpoint duty.' : 'I patrol the east concourse.';
        talk(name,pass ? 'Welcome back, '+pass+'. Your visitor pass is on file.' :
          greeting+' Are you here for the shuttle?',[
          pass?'Can I use my pass here?':'How do I get a visitor pass?',
          'Where does the shuttle leave from?', 'Just passing through.']);
      } else if (action.kind==='use') directory();
      else throw new Error('expired');
      return;
    }
    if (action.token!==panel.token) throw new Error('expired');
    if (action.kind==='dismissPage' || action.kind==='stopConversation' || action.event===1) return close();
    if (action.kind==='respond' && Number.isInteger(action.index) && action.index>=0 && action.index<(panel.choices?.length ?? 0) && panel.choices[action.index]) {
      if (step==='directions') {
        talk(panel.title,action.index===0?'Take the east lift. Show your pass to the attendant at the top.':'Safe travels.');
      } else if (action.index===0) {
        talk(panel.title,pass?'Yes. The checkpoint will recognize '+pass+'. You can take the east lift now.':
          'Use the terminal by the wall. Choose “Request a visitor pass” and enter a callsign. Come back when you have it.',
          ['Where do I go after that?','Thanks, I’ll take it from here.']);
        step='directions';
      } else talk(panel.title,action.index===1 ? 'East platform, above this hall. The terminal has the departure board.' : 'Keep to the right and watch for the patrol.');
    } else if (step==='directory' && Number.isInteger(action.row) && action.row>=0 && action.row<panel.rows.length) {
      if (action.event===2) directory(action.row);
      else if (action.row===0) show('input',{layout:'input',title:'Visitor pass',input:true,maximum:24,value:pass,resetText:true,
        prompt:'Choose a callsign for this visit. It stays in the offline preview.',buttons:[cancel,button('Review')]});
      else show('done',{layout:'message',title:panel.rows[action.row],prompt:action.row===1 ?
        'The next shuttle boards at the east platform. Boarding begins in 8 minutes.' :
        'East checkpoint  ·  Hall 8\nPassenger lift  ·  Upper landing\nShuttles  ·  East platform',buttons:[button('Done')]});
    } else if (step==='input') {
      draft=typeof action.value==='string' ? action.value.trim() : '';
      if (!draft || draft.length>24) throw new Error('callsign');
      show('confirm',{layout:'message',title:'Confirm visitor pass',prompt:'Issue a visitor pass to “'+draft+'” for the east checkpoint?',
        buttons:[cancel,button('Issue pass')]});
    } else if (step==='confirm') {
      pass=draft;
      show('done',{layout:'message',title:'Visitor pass issued',prompt:'Callsign  ·  '+pass+'\nAccess  ·  East checkpoint\n\nThe guards can now verify your pass.',
        buttons:[button('Done')]});
    } else if (step==='done') close();
    else throw new Error('invalidResponse');
  };
}
