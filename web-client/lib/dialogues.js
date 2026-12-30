import { LoginError } from './login.js';
import * as wire from './world-messages.js';
import { dialogueText } from './dialogue-text.js';
import { buildPage, pageValues } from './sui.js';

const reasons = [
  '', 'Your current posture or movement prevents that.', 'You lack the required ability.',
  'That target is not valid.', 'The target is too far away.', 'Your current state prevents that.',
  'A required condition is missing.', 'You do not have permission.', 'The server cancelled the request.',
];

export const dialogueActions = new Set(['converse','use','respond','stopConversation','pageEvent','dismissPage']);

// Reliable NPC messages identify the player rather than the speaker after
// start. Maintain one current speaker. Each response list or window revision
// receives a new browser token, independent of command and network IDs.
export class Dialogues {
  #actor;
  #scene;
  #menus;
  #emit;
  #send;
  #number;
  #serial=0;
  #npc;
  #pages=new Map();
  #commands=new Map();
  #opening;
  #readyAt=0;

  constructor(actor,scene,menus,emit,send,number) {
    this.#actor=actor;
    this.#menus=menus;
    this.#emit=emit;
    this.#send=send;
    this.#number=number;
    this.#scene=scene;
  }

  #text(raw,binary=false) {
    return dialogueText(raw,this.#scene.strings,id=>id===this.#actor.id ?
      this.#actor.name : this.#scene.contact(id)?.name || '',binary);
  }

  #notice(message) { this.#emit({type:'interaction',message}); }

  #show(session,view) {
    session.token=++this.#serial;
    this.#emit({type:'window',slot:session.slot,token:session.token,...view});
  }

  #showNpc() {
    const npc=this.#npc;
    this.#show(npc,{layout:'conversation',speaker:{id:npc.id,life:npc.life},
      title:npc.name,prompt:npc.text,choices:npc.choices,
      waiting:npc.waiting,final:npc.final,endLabel:npc.endLabel});
  }

  #close(session) {
    if (!session) return;
    if (session===this.#npc) this.#npc=undefined;
    else this.#pages.delete(session.page);
    this.#emit({type:'windowClose',slot:session.slot});
  }

  reset(scene) {
    this.#close(this.#npc);
    for (const p of this.#pages.values()) this.#close(p);
    this.#opening=undefined;
    this.#commands.clear();
    this.#readyAt=0;
    this.#scene=scene;
  }

  #queue(kind,session,packet,now) {
    const sequence=this.#number();
    this.#commands.set(sequence,{kind,session,token:session.token,due:now+10000});
    this.#send(packet(sequence));
  }

  #near(session) {
    const contact=this.#scene.contact(session.id,session.life);
    return contact && contact.range <= 6;
  }

  #validPage(p) {
    if (p.source && !this.#scene.contact(p.source.id,p.source.life)) return false;
    if (p.range > 0) {
      if (p.bound) {
        const ref=this.#scene.contact(p.bound.id,p.bound.life);
        return Boolean(ref && ref.range<=p.range);
      }
      if (Array.isArray(p.location) && p.location.every(n=>Number.isFinite(n) && Math.abs(n)<1e8)) return this.#scene.locationRange(p.location)<=p.range;
    }
    return true;
  }

  action(action,now=performance.now()) {
    if (!action || typeof action !== 'object' || Array.isArray(action) || !Number.isFinite(now)) {
      throw new LoginError('invalidResponse');
    }
    const {kind, token}=action;
    this.tick(now);
    if (kind==='use' || kind==='converse') {
      if (this.#opening || this.#npc || this.#pages.size) throw new LoginError('busy');
      if (now<this.#readyAt) throw new LoginError('cooldown');
      const {target,choice}=this.#menus.consume(action,now);
      const session={id:target.id,life:target.life,kind,due:now+8000};
      this.#opening=session;
      if (choice.notify) this.#send(wire.notifyMenu(target.id,choice.type));
      else this.#queue('converse',session,n=>wire.startConversation(this.#actor.id,n,target.id),now);
      return {pending:true};
    }
    if (kind==='respond' || kind==='stopConversation') {
      const npc=this.#npc;
      if (!npc || token!==npc.token || this.#pages.size) throw new LoginError('expired');
      if (kind==='stopConversation') {
        if (!npc.final) this.#queue('stop',npc,n=>wire.stopConversation(this.#actor.id,n),now);
        this.#close(npc);
        return {};
      }
      if (now<this.#readyAt) throw new LoginError('cooldown');
      const index=action.index;
      if (npc.final || npc.waiting || !Number.isInteger(index) || !npc.choices[index] || !this.#near(npc)) {
        throw new LoginError('invalidResponse');
      }
      npc.choices=[];
      npc.waiting=true;
      npc.due=now+10000;
      this.#showNpc();
      this.#queue('respond',npc,n=>wire.answerConversation(this.#actor.id,n,index),now);
      return {pending:true};
    }
    const page=[...this.#pages.values()].at(-1);
    if (!page || page.token!==token) throw new LoginError('expired');
    if (kind==='dismissPage') { this.#close(page); return {}; }
    if (kind!=='pageEvent' || page.state.view.layout==='unsupported') throw new LoginError('invalidResponse');
    const {index,values,close}=pageValues(page.state,action);
    if (close) this.#close(page);
    else {
      // Non-closing subscriptions remain active, but rotate their token so
      // a repeated submission of the old page cannot fire twice.
      const view=page.state.view;
      view.selected=action.row ?? -1;
      view.value=action.value ?? '';
      view.resetText=view.resetRow=false;
      this.#show(page,view);
    }
    this.#send(wire.pageResponse(page.page,index,values));
    return {};
  }

  #commandResult(event,now) {
    const cmd=this.#commands.get(event.sequence);
    if (!cmd || event.kind!=='say') return;
    this.#commands.delete(event.sequence);
    const wait=Number.isFinite(event.wait) ? Math.max(0,Math.min(event.wait,60)) : 0;
    this.#readyAt=Math.max(this.#readyAt,now+wait*1000);
    if (!event.result) {
      if (wait && cmd.session===this.#npc) this.#notice('Please wait '+wait.toFixed(1)+' s for the next action.');
      return;
    }
    if (this.#opening===cmd.session) this.#opening=undefined;
    else if (this.#npc===cmd.session && cmd.token===cmd.session.token && cmd.session.waiting) {
      cmd.session.waiting=false;
      cmd.session.due=0;
      this.#showNpc();
    } else if (cmd.kind!=='stop') return;
    this.#notice((reasons[event.result] || 'The server declined the request.')+
      (wait ? ' Wait '+wait.toFixed(1)+' s.' : ''));
  }

  #page(event) {
    const old=this.#pages.get(event.page);
    if (event.update && !old) return;
    if (!old && this.#pages.size>=8) { this.#notice('Too many open windows.'); return; }
    const source=event.update ? old.source : this.#opening?.kind==='use' ? this.#opening : undefined;
    if (source===this.#opening) this.#opening=undefined;
    const bound=event.object && event.object!=='0' && event.object!==this.#actor.id ?
      this.#scene.contact(event.object) : undefined;
    if (event.object && event.object!=='0' && event.object!==this.#actor.id && !bound && event.range>0) {
      this.#close(old);
      this.#notice('This window’s object is unavailable.');
      return;
    }
    const page={slot:'page-'+event.page,page:event.page,source,bound,location:event.location,range:event.range,
      state:buildPage(event,event.update ? old.state : undefined,raw=>this.#text(raw))};
    if (!this.#validPage(page)) { this.#close(old); this.#notice('The terminal is out of range.'); return; }
    if (!event.update) this.#pages.delete(event.page);
    this.#pages.set(event.page,page);
    this.#show(page,page.state.view);
  }

  receive(event,now=performance.now()) {
    if (!this.#scene || !event || typeof event !== 'object' || !Number.isFinite(now)) return;
    if (event.type==='result') { this.#commandResult(event,now); return; }
    if (event.type==='pageClose') { this.#close(this.#pages.get(event.page)); return; }
    if (event.type==='page') { this.#page(event); return; }
    if (event.type==='npcStart') {
      const contact=this.#scene.contact(event.id);
      const request=this.#opening;
      if (request?.kind==='converse' && (request.id!==event.id || request.life!==contact?.life)) return;
      this.#opening=undefined;
      this.#close(this.#npc);
      if (!contact || contact.range>6) { this.#notice('The speaker is out of reach.'); return; }
      this.#npc={slot:'npc',id:event.id,life:contact.life,name:contact.name,
        text:'',choices:[],waiting:true,due:now+10000};
      this.#showNpc();
      return;
    }
    const npc=this.#npc;
    if (!npc || npc.final) return;
    if (event.type==='npcStop') {
      if (event.id!==npc.id) return;
      // Some scripts send a standalone last line then an empty stop in the
      // same packet. Keep that line readable without reviving an old choice.
      const final=this.#text(event.prose,true) || this.#scene.strings.lookup(event.final) ||
        (!npc.waiting && !npc.choices.length && npc.text);
      if (!final) { this.#close(npc); return; }
      Object.assign(npc,{final:true,text:final,choices:[],waiting:false,endLabel:this.#text(event.response,true)});
    } else if (event.type==='npcText') {
      npc.text=this.#text(event.value) || 'The dialogue text is unavailable.';
      npc.choices=[];
      npc.waiting=false;
    } else if (event.type==='npcChoices') {
      if (!Array.isArray(event.choices)) return;
      npc.choices=event.choices.slice(0,255).map(value=>this.#text(value));
      npc.waiting=false;
    } else if (event.type==='npcInvalid') {
      npc.text='This response could not be displayed.';
      npc.choices=[];
      npc.waiting=false;
    } else return;
    npc.due=0;
    this.#showNpc();
  }

  tick(now) {
    for (const [seq,cmd] of this.#commands) if (cmd.due<=now) this.#commands.delete(seq);
    const opening=this.#opening;
    if (opening && (!this.#near(opening) || opening.due<=now)) {
      this.#opening=undefined;
      this.#notice(opening.due>now ? 'Target out of reach.' : opening.kind==='use' ?
        'No window opened. Check the game messages before using it again.' : 'No conversation started.');
    }
    const npc=this.#npc;
    if (npc && !this.#near(npc)) {
      this.#close(npc);
      if (!npc.final) this.#notice('The speaker is no longer in range.');
    } else if (npc?.waiting && npc.due<=now) {
      npc.waiting=false;
      npc.due=0;
      this.#showNpc();
      this.#notice('No reply received. End the conversation to close it.');
    }
    for (const page of this.#pages.values()) {
      if (!this.#validPage(page)) {
        this.#close(page);
        this.#notice('The terminal is no longer available.');
      }
    }
  }
}
