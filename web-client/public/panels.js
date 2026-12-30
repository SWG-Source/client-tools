import { conversationBubbles } from './conversation.js';
import { icon } from './radial.js';
import { previewDialogues } from './preview-dialogues.js';

const $=id=>document.getElementById(id);
const errors={
  target:'This menu is no longer available. Select the target again.',
  range:'Move within 6 m of the target and open its menu again.',
  expired:'This choice has expired. Open the menu again.',
  invalidResponse:'That response is no longer available.',
  callsign:'Enter a callsign of up to 24 characters.',
  cooldown:'The previous action is still in progress. Please wait a moment.',
  busy:'Finish the current interaction first.',
};
function element(tag,text,className) {
  const el=document.createElement(tag);
  if (text!=null) el.textContent=text;
  if (className) el.className=className;
  return el;
}

// Only scripted pages are modal. A terminal can temporarily cover speech,
// and closing it reveals the latest revision of the conversation.
export function panels({signal, preview, action, pause}) {
  const dialog=$('interaction'), fields=$('interaction-fields'), actions=$('interaction-actions');
  const pageNote=$('interaction-status'), toast=$('action-notice'), close=$('interaction-close');
  const stack=new Map();
  const send=preview ? previewDialogues(receive) : action;
  let active, busy=false, returnTo, toastTimer, replyTimer, starting=false;
  const bubbles=conversationBubbles({signal,
    reply:(state,index)=>submit(state,{kind:'respond',index}),
    end:escape=>{ if (escape) pause(); dismiss(); },
    leaveRange:()=>{
      if (!preview || busy || active?.layout!=='conversation') return;
      const final=active.final;
      dismiss();
      if (!final) notice('The speaker is no longer in range.');
    },
  });
  let surface=dialog, note=pageNote;
  const top=()=>[...stack.values()].at(-1);
  function notice(message='') {
    clearTimeout(toastTimer);
    toastTimer=undefined;
    toast.textContent='';
    if (!message) return;
    if (active) note.textContent=message;
    else {
      toast.textContent=message;
      toastTimer=setTimeout(()=>{toast.textContent='';},5000);
    }
  }

  function hide() {
    active=undefined;
    busy=false;
    clearTimeout(toastTimer);
    toastTimer=undefined;
    clearTimeout(replyTimer);
    replyTimer=undefined;
    bubbles.hide();
    if (dialog.open) {
      dialog.close();
      if (!signal.aborted) (returnTo?.isConnected && returnTo.closest?.('#comms,#parity-root') ?
        returnTo : $('stage').querySelector('canvas'))?.focus({preventScroll:true});
    }
    returnTo=undefined;
    fields.replaceChildren();
    actions.replaceChildren();
    note.textContent='';
  }

  function receive(event) {
    if (signal.aborted || !event || typeof event !== 'object') return;
    if (event.type==='interaction') { notice(event.message); return; }
    if (event.type==='windowClose') {
      stack.delete(event.slot);
      if (active?.slot!==event.slot) return;
      if (stack.size) draw(top());
      else hide();
      return;
    }
    if (event.type!=='window') return;
    const old=stack.get(event.slot);
    if (!old && stack.size>=32) {
      const victim=[...stack.keys()].find(k=>k!=='npc') ?? stack.keys().next().value;
      stack.delete(victim);
    }
    const same=old && old.layout===event.layout;
    const state={...event};
    const max=Number.isInteger(event.maximum) && event.maximum>=0 ? event.maximum : undefined;
    if (same && !event.resetText && event.input && typeof old.value==='string') state.value=max!==undefined?old.value.slice(0,max):old.value;
    if (same && !event.resetRow && old.selected>=0 && Array.isArray(event.rows) && old.selected<event.rows.length) state.selected=old.selected;
    if (event.slot==='npc' && !old && stack.size) {
      const pages=[...stack];
      stack.clear();
      stack.set(event.slot,state);
      for (const [k,v] of pages) stack.set(k,v);
    } else stack.set(event.slot,state);
    if (top()===state) draw(state);
  }

  async function start(intent,name) {
    if (starting || busy || signal.aborted || (active && active.layout!=='conversation')) return;
    starting=true;
    pause();
    try {
      if (active) {
        if (!active.final && intent.kind==='converse' && active.speaker?.id===intent.id && active.speaker.life===intent.life) return;
        await dismiss();
        if (active || signal.aborted) return;
      }
      notice(intent.kind==='use'?'Contacting '+name+'…':'Waiting for '+name+'…');
      await send(intent,name);
    }
    catch (err) { if (!signal.aborted) notice(Object.hasOwn(errors,err?.message)?errors[err.message]:'No confirmation. Check your game messages.'); }
    finally { starting=false; }
  }

  async function submit(state,request) {
    if (signal.aborted || state!==active || busy) return;
    busy=true;
    surface.setAttribute('aria-busy','true');
    note.textContent='Sending…';
    try {
      await send({...request,token:state.token});
      if (signal.aborted || state!==active) return;
      if (request.kind==='stopConversation' || request.kind==='dismissPage') {
        receive({type:'windowClose',slot:state.slot});
      } else {
        note.textContent='Waiting for the server…';
        // Do not replay a submitted choice on a delayed or lost stream.
        clearTimeout(replyTimer);
        replyTimer=setTimeout(()=>{
          replyTimer=undefined;
          if (state===active && !signal.aborted) { busy=false; state.uncertain=true; surface.removeAttribute('aria-busy'); note.textContent='No confirmation. Close this window to continue.'; }
        },8000);
      }
    } catch (err) {
      if (state!==active || signal.aborted) return;
      busy=false;
      surface.removeAttribute('aria-busy');
      if (err?.message==='expired') {
        receive({type:'windowClose',slot:state.slot});
        notice(errors.expired);
      } else {
        const known=Object.hasOwn(errors,err?.message);
        if (!known) state.uncertain=true;
        note.textContent=known?errors[err.message]:'No confirmation. Check the game before trying again.';
      }
    }
  }

  function sendEvent(state,index) {
    if (state.uncertain) return;
    submit(state,{kind:'pageEvent',event:index,row:state.selected ?? -1,value:state.value ?? ''});
  }

  function dismiss() {
    if (!active || busy) return;
    if (active.layout==='conversation') return submit(active,{kind:'stopConversation'});
    const cancel=Array.isArray(active.buttons)?active.buttons.find(b=>b && typeof b==='object' && b.role==='cancel' && !b.disabled && typeof b.label==='string' && /^(cancel|no|close|back)$/i.test(b.label)):undefined;
    if (cancel && !active.uncertain) sendEvent(active,cancel.event);
    else submit(active,{kind:'dismissPage'});
  }

  function button(parent,label,cls,activate) {
    const btn=element('button',label,cls);
    btn.type='button';
    btn.onclick=e=>{ if (e.detail<2 && !busy) activate(); };
    parent.append(btn);
    return btn;
  }

  function draw(state) {
    const npc=state.layout==='conversation';
    if (!npc && !dialog.open) returnTo=document.activeElement;
    if (!npc || active?.layout!=='conversation') pause();
    const old=active, focused=document.activeElement?.dataset?.row;
    active=state;
    busy=false;
    clearTimeout(replyTimer);
    replyTimer=undefined;
    notice();
    surface=npc?bubbles.root:dialog;
    note=npc?bubbles.note:pageNote;
    surface.removeAttribute('aria-busy');
    note.textContent='';
    if (npc) {
      if (dialog.open) {
        dialog.close();
        returnTo=undefined;
        $('stage').querySelector('canvas')?.focus({preventScroll:true});
      }
      bubbles.show(state);
      return;
    }
    bubbles.hide();
    dialog.dataset.layout=state.layout;
    $('interaction-icon').replaceChildren(icon('console-icon'));
    $('interaction-title').textContent=state.title;
    $('interaction-kind').textContent=preview?'Offline preview  ·  Terminal':'Terminal';
    $('interaction-prompt').textContent=state.prompt;
    $('interaction-content').scrollTop=0;
    fields.replaceChildren();
    actions.replaceChildren();
    let focus;
    if (state.layout==='unsupported') {
      focus=button(actions,'Dismiss','secondary',dismiss);
    } else {
      const buttons=(Array.isArray(state.buttons)?state.buttons:[]).filter(b=>b && typeof b==='object');
      const rows=Array.isArray(state.rows)?state.rows:[];
      const updateButtons=()=>{
        for (const [i,option] of buttons.entries()) {
          if (!actions.children[i]) continue;
          actions.children[i].disabled=option.disabled ||
            (state.list && (state.selected ?? -1)<0 && option.role==='ok');
        }
      };
      if (state.list) {
        const group=element('div',null,'station-list');
        group.setAttribute('role','group');
        group.setAttribute('aria-label','Options');
        fields.append(group);
        rows.forEach((label,i)=>{
          const btn=button(group,'','station-row',()=>{
            if (state.selected===i) return;
            state.selected=i;
            for (const option of group.children) option.setAttribute('aria-pressed',String(option===btn));
            updateButtons();
            if (state.change!=null) sendEvent(state,state.change);
          });
          btn.append(element('span',String(i+1).padStart(2,'0'),'choice-key'),element('span',label),icon('right'));
          btn.dataset.row=String(i);
          btn.setAttribute('aria-pressed',String(state.selected===i));
          btn.disabled=state.disabled;
          if (!focus || state.selected===i || (old?.slot===state.slot && focused===String(i))) focus=btn;
        });
      }
      if (state.input) {
        const input=element('input');
        input.autocomplete='off';
        input.setAttribute('aria-labelledby','interaction-prompt');
        if (Number.isInteger(state.maximum) && state.maximum>=0) input.maxLength=state.maximum;
        input.disabled=state.disabled;
        input.value=state.value ?? '';
        input.oninput=()=>{state.value=input.value; note.textContent='';};
        fields.append(input);
        focus=input;
      }
      for (const opt of buttons) {
        button(actions,opt.label,opt.role,()=>sendEvent(state,opt.event));
      }
      updateButtons();
      // Do not default keyboard focus to a potentially consequential answer.
      focus??=actions.querySelector('.cancel:not(:disabled)') || close;
    }
    if (!dialog.open) dialog.showModal();
    (focus?.disabled ? close : focus).focus({preventScroll:true});
    if (focus?.dataset.row!=null) focus.scrollIntoView({block:'nearest'});
  }

  dialog.addEventListener('cancel',e=>{e.preventDefault(); dismiss();},{signal});
  close.addEventListener('click',dismiss,{signal});
  dialog.addEventListener('keydown',e=>{
    e.stopPropagation();
    if (e.key==='Escape') { e.preventDefault(); if (!e.repeat) dismiss(); return; }
    if (e.target?.tagName==='INPUT' || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.repeat && (e.key==='Enter' || e.key===' ')) { e.preventDefault(); return; }
    const rows=[...fields.querySelectorAll('button[data-row]:not(:disabled)')];
    if (!rows.length) return;
    if (/^[1-9]$/.test(e.key) && !e.repeat) {
      e.preventDefault();
      fields.querySelector('[data-row="'+(Number(e.key)-1)+'"]')?.click();
    } else if (e.key==='ArrowDown' || e.key==='ArrowUp') {
      e.preventDefault();
      const offset=e.key==='ArrowDown'?1:-1;
      const idx=rows.indexOf(e.target);
      const next=idx<0?(offset>0?0:rows.length-1):(idx+offset+rows.length)%rows.length;
      rows[next].focus();
    }
  },{signal});
  function reset() { stack.clear(); hide(); notice(); }
  signal.addEventListener('abort',reset,{once:true});
  return {start,receive,reset,bubbles};
}
