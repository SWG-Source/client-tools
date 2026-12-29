import { LoginError } from './login.js';

// Recognize a small set of existing Script templates. Never interpret server
// widget names as selectors, scripts, URLs, paths or browser event handlers.
const layouts = new Map([
  ['script.messagebox','message'], ['script.listbox','list'], ['script.inputbox','input'],
]);
const title = 'bg.caption.lbltitle', prompt = 'prompt.lblprompt';
const buttons = ['btnok','btncancel','btnother','btnrevert'];
const sources = ['list.datalist','datainput'];
const fields = new Set([title,prompt,...buttons,'txtinput','cmbinput','list.lstlist','this']);
const properties = new Set(['text','localtext','visible','enabled','maxlength','selectedindex','selectedrow']);
const returned = new Set([
  title+'.text', prompt+'.text', title+'.localtext', prompt+'.localtext',
  'list.lstlist.selectedrow','list.lstlist.selectedindex','list.lstlist.selectedtext',
  'txtinput.localtext','txtinput.text','txtinput.maxlength','cmbinput.selectedtext',
  'cmbinput.selectedindex','this.otherpressed',
]);

function check(condition) { if (!condition) throw new LoginError('unsupported'); }
function safe(value) {
  check(typeof value === 'string' && value.length <= 4096 && !/(?:https?:\/\/|javascript:|data:text\/|<\s*(?:script|iframe)\b)/i.test(value));
  return value;
}

function subscribe(state, narrow) {
  const [widget, code, callback, ...args] = narrow;
  const type = code?.charCodeAt(0), key = widget.toLowerCase();
  check(code?.length === 1 && callback && args.length%2 === 0 && state.subscriptions.length < 16);
  check(((type === 9 || type === 10) && !key) || (type === 1 && buttons.includes(key)) ||
    (type === 4 && ['list.lstlist','cmbinput'].includes(key)));
  const props = [];
  for (let i=0;i<args.length;i+=2) {
    const prop=(args[i]+'.'+args[i+1]).toLowerCase();
    check(returned.has(prop));
    props.push(prop);
  }
  check(!state.subscriptions.some(s=>s.type===type && s.widget===key));
  state.subscriptions.push({index:state.subscriptions.length, type, widget:key, props});
}

function apply(state, cmd, text, update) {
  const {code,wide,narrow} = cmd;
  const widget=narrow[0]?.toLowerCase(), property=narrow[1]?.toLowerCase();
  if (code===5) {
    check(!update && !wide.length);
    subscribe(state,narrow);
    return;
  }
  if (code===1 || code===4) {
    check(sources.includes(widget));
    if (code===1) {
      state.options.clear();
      state.resetRow=true;
      return;
    }
    check(property==='name' && wide.length===1 && /^[\w-]{1,64}$/.test(wide[0]) && state.options.size<256);
    state.options.set(wide[0].toLowerCase(), '');
    return;
  }
  check(code===3 && narrow.length===2 && wide.length===1);
  const value=safe(text(wide[0]));
  if (sources.some(source=>widget.startsWith(source+'.'))) {
    const key=widget.split('.').at(-1);
    check(state.options.has(key) && ['text','localtext'].includes(property));
    state.options.set(key,value);
    return;
  }
  check(fields.has(widget) && properties.has(property));
  const name=widget+'.'+property;
  if (property==='enabled' || property==='visible') check(/^(true|false|0|1)$/i.test(value));
  if (property==='maxlength') check(/^\d{1,5}$/.test(value));
  if (property==='selectedrow' || property==='selectedindex') {
    check(/^(?:-1|\d{1,3})$/.test(value));
    state.resetRow=true;
  }
  if (widget==='txtinput' && ['text','localtext'].includes(property)) state.resetText=true;
  if (property==='text' || property==='localtext') {
    state.props.set(widget+'.text',value);
    state.props.set(widget+'.localtext',value);
  } else state.props.set(name,value);
}

function project(state) {
  const {props,subscriptions,layout} = state;
  const get=(key,fallback='')=>props.get(key) ?? fallback;
  const flag=(key,fallback=true)=>/^(true|1)$/i.test(get(key,String(fallback)));
  const visible=(key,fallback)=>flag(key+'.visible',fallback);
  const enabled=key=>flag(key+'.enabled');
  const combo=layout==='input' && visible('cmbinput',false);
  const input=layout==='input' && !combo && visible('txtinput');
  const list=layout==='list' && visible('list.lstlist') || combo;
  const rows=list ? [...state.options.values()] : [];
  check(rows.every(Boolean));
  const maximum=Math.min(1024,Number(get('txtinput.maxlength','256')));
  const selected=Number(get(combo?'cmbinput.selectedindex':'list.lstlist.selectedrow','-1'));
  const view={layout,title:get(title+'.text','Terminal'),prompt:get(prompt+'.text'),rows,
    list, selected:selected>=0 && selected<rows.length ? selected : -1,
    input, maximum, value:input ? get('txtinput.text').slice(0,maximum) : '',
    disabled:input ? !enabled('txtinput') : !enabled(combo?'cmbinput':'list.lstlist'),
    resetText:state.resetText,resetRow:state.resetRow,buttons:[]};
  if (!visible(prompt)) view.prompt='';
  const add=(sub,widget,variant=false)=>{
    if (!visible(widget,!['btnother','btnrevert'].includes(widget))) return;
    const role=widget==='btnok'?'ok':widget==='btncancel'?'cancel':'other';
    const label=get(widget+'.text',role==='ok'?'OK':role==='cancel'?'Cancel':'');
    check(label && label.length<=128);
    view.buttons.push({event:sub.index+(variant?16:0),label,role,disabled:!enabled(widget)});
  };
  for (const sub of subscriptions) {
    if (sub.type===4) {
      check(list);
      view.change=sub.index;
    } else if (sub.type===1) add(sub,sub.widget);
    else if (sub.type===10) add(sub,'btncancel');
    else if (sub.type===9) {
      add(sub,'btnok');
      if (sub.props.includes('this.otherpressed')) add(sub,'btnother',true);
    }
  }
  check(view.buttons.length || view.change!=null);
  return view;
}

// Page updates modify a copy and keep the original ordered subscriptions.
// On an unsupported change invalidate the old controls instead of answering it.
export function buildPage(event, previous, text) {
  try {
    check(event && typeof event === 'object' && typeof event.template === 'string' &&
      Array.isArray(event.commands) && typeof text === 'function');
    const layout=layouts.get(event.template.toLowerCase());
    check(layout && (!event.update || previous?.layout===layout));
    const state={layout, props:new Map(previous?.props),options:new Map(previous?.options),
      subscriptions:previous?.subscriptions.slice() || [],resetRow:!event.update,resetText:!event.update};
    for (const cmd of event.commands) apply(state,cmd,text,event.update);
    state.view=project(state);
    return state;
  } catch {
    return {view:{layout:'unsupported',title:'Unsupported window',
      prompt:'This window needs controls the web client cannot display. You can close it without sending an answer.',
      buttons:[]}};
  }
}

// Reconstruct values in the precise order requested for this event. Data
// supplied by the browser is limited to a visible row or editable text.
export function pageValues(state, action) {
  const invalid=()=>{throw new LoginError('invalidResponse');};
  if (!state || typeof state !== 'object' || !state.view || typeof state.view !== 'object' ||
      !Array.isArray(state.view.buttons) || !Array.isArray(state.view.rows) ||
      !action || typeof action !== 'object' || Array.isArray(action)) invalid();
  const {view,subscriptions,props} = state;
  const {event,row=-1,value=''} = action;
  const button=view.buttons.find(b=>b && b.event===event);
  if (!Number.isInteger(event) || (!button && event!==view.change) || button?.disabled) invalid();
  const sub=Array.isArray(subscriptions) ? subscriptions[event%16] : undefined;
  if (!sub || !Array.isArray(sub.props) || typeof props?.get !== 'function' || event<0 || !Number.isInteger(row) || row < -1 || row >= view.rows.length) invalid();
  if (typeof value!=='string' || !value.isWellFormed() || /[\x00-\x1f\x7f]/.test(value) ||
      (value && !view.input) || value.length>view.maximum) invalid();
  if (view.disabled && (value!==view.value || row!==view.selected)) invalid();
  if (view.list && row===-1 && button?.role!=='cancel' && event<16) invalid();
  const values=sub.props.map(key=>{
    switch(key) {
      case 'list.lstlist.selectedrow':
      case 'list.lstlist.selectedindex':
      case 'cmbinput.selectedindex': return String(row);
      case 'list.lstlist.selectedtext':
      case 'cmbinput.selectedtext': return view.rows[row] ?? '';
      case 'txtinput.localtext':
      case 'txtinput.text': return value;
      case 'txtinput.maxlength': return String(view.maximum);
      case 'this.otherpressed': return event>=16 ? 'true' : 'false';
      default: return props.get(key) ?? '';
    }
  });
  return {index:sub.index,values,close:sub.type===9 || sub.type===10};
}
