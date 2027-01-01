// Ground conversations are attached to the speaking actor. Use the projected
// head, not the selected object's name or the original right-click location.
const $ = id => document.getElementById(id);
const clamp = (n,lo,hi) => Math.max(lo,Math.min(n,hi));

export function speakerActor(actors, speaker) {
  const actor=actors?.get?.(speaker?.id);
  return actor?.entity && actor.entity.life===speaker?.life ? actor : undefined;
}

// Use the two sides of the face whenever possible. At a screen edge put
// both groups on the roomy side. On a phone stack them above/below the face.
export function bubbleSpace({x,y,radius,width,height}, hasReplies) {
  const pad=12, gap=radius+21;
  const left=x-gap-pad, right=width-x-gap-pad;
  const split=hasReplies && left>=222 && right>=232;
  const side=split || left>=250 && (!hasReplies || left>=right) ? 'left' : 'right';
  const vertical=!split && Math.max(left,right)<250;
  const top=height<450 ? 8 : Math.min(110,Math.round(height*0.13));
  const bottom=height-(height<450 ? 8 : Math.min(102,Math.round(height*0.14)));
  const room=bottom-top;
  const max=split ? room : Math.floor((room-12)*(hasReplies?0.5:1));
  const space=vertical ? width-2*pad : side==='left' ? left : right;
  return {x,y,gap,top,bottom,width,split,vertical,side,
    speechWidth:Math.min(330,split?left:space),
    replyWidth:Math.min(354,split?right:space),
    speechHeight:Math.min(320,max),replyHeight:Math.min(390,max)};
}

export function bubblePositions(space, speech, replies) {
  const {x,y,gap,top,bottom,width,split,vertical,side}=space;
  const together=!split && replies.height>0;
  const pair=speech.height+(together ? replies.height+10 : 0);
  let sy=clamp(y-pair/2,top,bottom-pair);
  let sx=side==='left' ? x-gap-speech.width : x+gap;
  let rx=split || side==='right' ? x+gap : x-gap-replies.width;
  let ry=split ? clamp(y-replies.height/2,top,bottom-replies.height) : sy+speech.height+10;
  let tail=side==='left'?'right':'left';
  if (vertical) {
    const center=w=>clamp(x-w/2,12,width-12-w);
    sx=center(speech.width);
    rx=center(replies.width);
    // Keep the face between speech and replies if there is space to do so.
    const above=y-gap-speech.height, below=y+gap;
    if (above>=top && (!together || below+replies.height<=bottom)) {
      sy=above;
      ry=below;
      tail='bottom';
    } else if (bottom-y>=y-top) {
      sy=clamp(below,top,bottom-pair);
      ry=sy+speech.height+10;
      tail='top';
    } else {
      sy=clamp(above,top+pair-speech.height,bottom-speech.height);
      ry=sy-10-replies.height;
      tail='bottom';
    }
  }
  const tip=vertical ? clamp(x-sx,21,speech.width-21) : clamp(y-sy,20,speech.height-20);
  // Reserve the whole reply group so nameplates never show between answers.
  const bounds=[{left:sx,top:sy,right:sx+speech.width,bottom:sy+speech.height,bubble:true}];
  if (replies.height) bounds.push({left:rx,top:ry,right:rx+replies.width,bottom:ry+replies.height,bubble:true});
  return {sx,sy,rx,ry,tail,tip,bounds};
}

export function replyOptions(state) {
  if (!state || state.waiting) return [];
  if (state.final) return state.endLabel ? [{label:state.endLabel,end:true}] : [];
  // Preserve the server index even if an individual line could not be decoded.
  return (Array.isArray(state.choices) ? state.choices : [])
    .flatMap((label,index)=>typeof label==='string' && label.trim() ? [{label,index}] : []);
}

export function conversationBubbles({signal,reply,end,leaveRange}) {
  const root=$('conversation-bubbles'), speech=$('npc-speech'), replies=$('npc-replies');
  const line=$('npc-line'), speakerName=$('npc-speaker'), close=$('npc-end'), note=$('npc-status');
  const focusScene=()=>$('stage').querySelector('canvas')?.focus({preventScroll:true});
  let active,expiry,previous;
  const move=(el,x,y)=>{ el.style.transform='translate('+Math.round(x)+'px,'+Math.round(y)+'px)'; };
  function position(head) {
    if (!active || !head || !Number.isFinite(head.x) || !Number.isFinite(head.y) ||
        !Number.isFinite(head.radius) || !(head.width>0) || !(head.height>0)) {
      if (!root.hidden && !signal.aborted && root.contains(document.activeElement)) focusScene();
      root.hidden=true;
      previous=undefined;
      return [];
    }
    const space=bubbleSpace(head,!replies.hidden);
    root.hidden=false;
    // Avoid reflow when the speaker simply moved a few pixels.
    for (const [key,limit] of [['speechWidth','--speech-width'],['replyWidth','--reply-width'],
      ['speechHeight','--speech-height'],['replyHeight','--reply-height']]) {
      const size=Math.floor(space[key]);
      if (size!==previous?.[key]) root.style.setProperty(limit,size+'px');
      space[key]=size;
    }
    previous=space;
    const measure=el=>({width:Number.isFinite(el?.offsetWidth)?el.offsetWidth:0,height:Number.isFinite(el?.offsetHeight)?el.offsetHeight:0});
    const speechSize=measure(speech), replySize=measure(replies);
    const {sx,sy,rx,ry,tail,tip,bounds}=bubblePositions(space,speechSize,replySize);
    move(speech,sx,sy);
    if (!replies.hidden) move(replies,rx,ry);
    if (speech.dataset.tail!==tail) speech.dataset.tail=tail;
    speech.style.setProperty('--tip',Math.round(tip)+'px');
    root.classList.toggle('over-radar',bounds.some(p=>p.right>head.width-185 && p.top<255));
    root.classList.toggle('over-target',bounds.some(p=>p.left<395 && p.top<250));
    return bounds;
  }
  function hide() {
    clearTimeout(expiry);
    active=previous=undefined;
    if (!signal.aborted && root.contains(document.activeElement)) focusScene();
    root.hidden=true;
    replies.replaceChildren();
    speakerName.textContent=line.textContent=note.textContent='';
  }
  function show(state) {
    if (!state || typeof state !== 'object') return;
    clearTimeout(expiry);
    if (root.contains(document.activeElement)) focusScene();
    if (active?.speaker?.id!==state.speaker?.id || active?.speaker?.life!==state.speaker?.life) position();
    active=state;
    speakerName.textContent=state.title ?? '';
    close.title=state.final?'Close (Esc)':'End conversation (Esc)';
    close.setAttribute('aria-label',state.final?'Close conversation':'End conversation');
    if (line.textContent!==state.prompt) {
      line.textContent=state.prompt || (state.waiting?'…':'');
      line.scrollTop=0;
    }
    note.textContent=state.waiting && state.prompt ? 'Waiting for a reply…' : '';
    replies.replaceChildren();
    const options=replyOptions(state);
    replies.hidden=!options.length;
    options.forEach(({label,index,end:local},i)=>{
      const button=document.createElement('button');
      button.type='button';
      const number=document.createElement('span');
      number.className='reply-key';
      number.textContent=String(i+1);
      if (i<9) button.setAttribute('aria-keyshortcuts',String(i+1));
      const text=document.createElement('span');
      text.textContent=label;
      button.append(number,text);
      button.onclick=e=>{
        if (e.detail>1 || active!==state || state.uncertain || root.hidden) return;
        if (local) end();
        else reply(state,index);
      };
      replies.append(button);
    });
    replies.scrollTop=0;
    if (state.final && !options.length) {
      // The server has finished. Only retire the local farewell, never pick
      // an answer by timeout, and never close the next speaker's bubble.
      expiry=setTimeout(()=>{ if (active===state) end(); },clamp((state.prompt?.length || 0)*70,8500,30000));
    }
  }

  signal.addEventListener('abort',hide,{once:true});
  close.addEventListener('click',()=>end(),{signal});
  window.addEventListener('keydown',e=>{
    if (!active || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing ||
        !e.target?.closest?.('#stage,#player,#conversation-bubbles') ||
        !$('radial').hidden || !$('inspector').hidden) return;
    if (e.key==='Escape') {
      e.preventDefault();
      if (!e.repeat) end(true);
      return;
    }
    if (root.hidden) return;
    if (e.repeat && ['Enter',' '].includes(e.key) && root.contains(e.target)) e.preventDefault();
    if (replies.hidden || e.shiftKey) return;
    const buttons=[...replies.children];
    if (/^[1-9]$/.test(e.key)) {
      e.preventDefault();
      if (!e.repeat) buttons[Number(e.key)-1]?.click();
    } else if (e.key==='ArrowDown' || e.key==='ArrowUp') {
      e.preventDefault();
      const step=e.key==='ArrowDown'?1:-1;
      const current=buttons.indexOf(e.target);
      const index=current<0 ? (step>0 ? 0 : buttons.length-1) : (current+step+buttons.length)%buttons.length;
      buttons[index].focus({preventScroll:true});
      buttons[index].scrollIntoView({block:'nearest'});
    }
  },{signal});
  return {root,note,show,hide,position,leaveRange,get speaker(){return active?.speaker;}};
}
