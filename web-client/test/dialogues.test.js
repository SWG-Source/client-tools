import test from 'node:test';
import assert from 'node:assert/strict';
import { Dialogues } from '../lib/dialogues.js';
import { buildPage, pageValues } from '../lib/sui.js';
import { dialogueText } from '../lib/dialogue-text.js';
import { bubblePositions, bubbleSpace, replyOptions, speakerActor } from '../public/conversation.js';
import { previewDialogues } from '../public/preview-dialogues.js';
import { Strings } from '../lib/strings.js';
import { menuItems } from '../lib/interactions.js';
import { menuRequest, notifyMenu } from '../lib/world-messages.js';

const prop=(widget,key,value)=>({code:3,narrow:[widget,key],wide:[value]});
const subscribe=(kind,widget='',...pairs)=>({code:5,narrow:[widget,String.fromCharCode(kind),'callback',...pairs],wide:[]});
const input={type:'page',page:51,template:'Script.inputBox',object:'7',range:4,commands:[
  prop('Prompt.lblPrompt','Text','Set a name'),prop('txtInput','MaxLength','6'),
  prop('txtInput','Text','Me'),prop('btnOk','Text','Save'),
  subscribe(10),subscribe(9,'','txtInput','LocalText','txtInput','MaxLength'),
]};
const texts=new Strings();
const project=(event,previous)=>buildPage(event,previous,value=>dialogueText(value,texts));

test('terminal replies use the server property order, widget state and input bounds',()=>{
  const page=project(input);
  assert.equal(page.view.layout,'input');
  assert.deepEqual(page.view.buttons.map(b=>b.label),['Cancel','Save']);
  assert.deepEqual(pageValues(page,{event:1,value:'Héllo'}),{index:1,values:['Héllo','6'],close:true});
  for (const invalid of [{value:'exceeds'},{event:2},{value:'\0'},{value:'\ud800'},{row:0},{event:17}]) {
    assert.throws(()=>pageValues(page,{event:1,...invalid}),{code:'invalidResponse'});
  }
  const updated=project({...input,update:true,commands:[
    prop('txtInput','Enabled','false'),prop('btnOk','Visible','false')
  ]},page);
  assert.equal(updated.view.resetText,false);
  assert.equal(updated.view.buttons.length,1);
  assert.equal(page.view.buttons.length,2);
  assert.throws(()=>pageValues(updated,{event:1,value:'Me'}),{code:'invalidResponse'});
  assert.throws(()=>pageValues(updated,{event:0,value:'Them'}),{code:'invalidResponse'});
  assert.deepEqual(pageValues(updated,{event:0,value:'Me'}).values,[]);
  const confirmation=project({template:'Script.messageBox',commands:[prop('btnOk','Text','@yes'),
    prop('btnOther','Visible','true'),prop('btnOther','Text','Later'),subscribe(9,'','this','otherPressed')]});
  assert.deepEqual(confirmation.view.buttons.map(b=>b.label),['Yes','Later']);
  assert.deepEqual(pageValues(confirmation,{event:16}),{index:0,values:['true'],close:true});
  assert.deepEqual(pageValues(confirmation,{event:0}).values,['false']);
});

test('unsupported templates, callbacks, links and invalid updates never leave active buttons',()=>{
  const previous=project(input);
  for (const event of [
    {...input,template:'Script.custom'},
    {...input,commands:[subscribe(2)]},
    {...input,commands:[subscribe(9,'','private','text')]},
    {...input,update:true,commands:[subscribe(9)]},
    {...input,update:true,commands:[prop('txtInput','Text','https://example.invalid')]},
    {...input,update:true,commands:[prop('unknown','Text','Next')]},
    {...input,update:true,commands:[{code:99}]},
  ]) {
    const page=project(event,previous);
    assert.equal(page.view.layout,'unsupported');
    assert.throws(()=>pageValues(page,{event:0}),{code:'invalidResponse'});
  }
});

test('only eligible server entries enable interactions and range, flags and roles take precedence',()=>{
  const entries=[{item:1,type:26,flags:1,label:''},{item:2,type:21,flags:3,label:'Open'}];
  const items=(category,range=1,options=entries)=>menuItems(options,texts,{category,range});
  assert.equal(items('Creature')[0].action,'converse');
  assert.equal(items('Creature')[1].action,undefined);
  assert.equal(items('Player')[0].action,undefined);
  assert.equal(items('Terminal')[1].action,'use');
  assert.match(items('Terminal',7)[1].reason,/6 m/);
  for(const flags of [1,2,7])assert.equal(items('Terminal',1,[{...entries[1],flags}])[0].action,undefined);
  const request=menuRequest('1','7',6,true);
  assert.equal(request.readUInt32LE(42),2);
  assert.equal(request.readUInt16LE(48),26);
  for(const type of [0,-1,1.5,65536,'21'])assert.throws(()=>notifyMenu('7',type),{code:'invalidMessage'});
  assert.equal(notifyMenu('7',123).readUInt16LE(14),123);
});

function encounter() {
  let number=0;
  const events=[],packets=[];
  const people=new Map([['7',{id:'7',life:1,range:3,name:'Guide'}],['8',{id:'8',life:2,range:5,name:'Pilot'}]]);
  const scene={strings:texts,contact(id,life) {
    const person=people.get(id);
    if(life==null || life===person?.life)return person;
  }};
  const menus={consume:()=>({target:people.get('7'),choice:{notify:false,type:26}})};
  const manager=new Dialogues({id:'1',name:'Tester'},scene,menus,e=>events.push(e),p=>packets.push(p),()=>++number);
  return {manager,scene,people,events,packets,last:()=>events.at(-1),send:(e,at=20)=>manager.receive(e,at),
    act:(kind,token,extra={},at=30)=>manager.action({kind,token,...extra},at)};
}

test('speaker replacement, command delays, expired responses and target loss do not leak choices',()=>{
  const {manager,people,packets,last,act,send,events}=encounter();
  act('converse',undefined,{},1);
  send({type:'result',kind:'say',sequence:1,wait:1,result:0});
  send({type:'npcStart',id:'7'});
  send({type:'npcChoices',choices:['First']});
  const old=last();
  assert.throws(()=>act('respond',old.token,{index:0}),{code:'cooldown'});
  act('respond',old.token,{index:0},1100);
  send({type:'npcChoices',choices:['Second']},1101);
  act('respond',last().token,{index:0},1102);
  const waiting=last();
  send({type:'result',kind:'say',sequence:2,result:4},1103);
  assert.equal(last(),waiting);
  send({type:'npcStart',id:'8'},1104);
  send({type:'npcChoices',choices:['Third']},1105);
  assert.equal(last().title,'Pilot');
  assert.throws(()=>act('respond',old.token,{index:0},1106),{code:'expired'});
  people.delete('8');
  manager.tick(1200);
  assert.equal(events.at(-2).type,'windowClose');
  assert.match(last().message,/range/);
  assert.equal(packets.length,3);
});

test('window updates, server close, dismissal, reset and lost range invalidate the right page',()=>{
  const {manager,scene,people,packets,last,act,send}=encounter();
  send(input);
  const first=last();
  send({...input,page:52,template:'Script.custom'});
  assert.equal(last().layout,'unsupported');
  assert.throws(()=>act('pageEvent',first.token,{event:1,value:'Yes'}),{code:'expired'});
  act('dismissPage',last().token);
  send({type:'pageClose',page:51});
  assert.equal(last().slot,first.slot);
  assert.throws(()=>act('pageEvent',first.token,{event:1,value:'Yes'}),{code:'expired'});
  send(input);
  people.get('7').range=5;
  assert.throws(()=>act('pageEvent',last().token,{event:1,value:'Yes'}),{code:'expired'});
  people.get('7').range=2;
  send(input);
  const token=last().token;
  manager.reset(scene);
  assert.throws(()=>act('pageEvent',token,{event:0}),{code:'expired'});
  assert.equal(packets.length,0);
});

test('localized prose survives binary padding and handles incomplete lines safely',()=>{
  const key=Buffer.from([1,0,97,0,0,0,0,1,0,98]);
  const line=Buffer.concat([Buffer.from([0,0,1]),Buffer.alloc(4),key,
    Buffer.from([7]),Buffer.alloc(19),Buffer.alloc(40),Buffer.of(4,0,0,0),Buffer.alloc(5)]);
  const strings={lookup:v=>v.key==='b'?'Hello %TU, gate %DI.':'',text:v=>v};
  assert.equal(dialogueText('\0'+line.toString('utf16le'),strings,id=>id==='7'?'Pilot':''),'Hello Pilot, gate 4.');
  assert.equal(dialogueText('Default\0\0',texts),'Default');
});

test('offline passenger pass goes through list, input, confirmation and an NPC follow-up',()=>{
  let state;
  const preview=previewDialogues(event=>state=event);
  const act=(kind,extra={})=>preview({kind,token:state?.token,...extra},'Kara Sen');
  act('use');
  act('pageEvent',{event:2,row:0});
  assert.equal(state.selected,0);
  act('pageEvent',{event:0,row:0});
  assert.equal(state.layout,'input');
  assert.throws(()=>act('pageEvent',{event:0,value:'  '}),/callsign/);
  act('pageEvent',{event:0,value:'Nova'});
  assert.match(state.prompt,/Nova/);
  act('pageEvent',{event:0});
  act('pageEvent',{event:0});
  act('converse',{id:'watch',life:2});
  assert.deepEqual(state.speaker,{id:'watch',life:2});
  assert.match(state.prompt,/Nova/);
  act('respond',{index:0});
  assert.match(state.prompt,/recognize/);
  assert.deepEqual(state.speaker,{id:'watch',life:2});
  act('respond',{index:1});
  assert.equal(state.final,true);
  assert.deepEqual(replyOptions(state),[]);
  act('stopConversation');
  assert.equal(state.type,'windowClose');
});

test('a final spoken line survives an immediate empty stop with no fabricated reply or outgoing command',()=>{
  const {act,send,last,packets}=encounter();
  send({type:'npcStart',id:'7'});
  send({type:'npcText',value:'All clear.'});
  send({type:'npcChoices',choices:[]});
  const prior=last();
  assert.deepEqual(prior.speaker,{id:'7',life:1});
  send({type:'npcStop',id:'7',prose:'',response:''});
  assert.equal(last().prompt,'All clear.');
  assert.equal(last().final,true);
  assert.deepEqual(replyOptions(last()),[]);
  assert.throws(()=>act('respond',prior.token,{index:0}),{code:'expired'});
  assert.throws(()=>act('respond',last().token,{index:0}),{code:'invalidResponse'});
  act('stopConversation',last().token);
  assert.equal(last().type,'windowClose');
  assert.equal(packets.length,0);
});

test('speech belongs to the exact rendered lifetime and selectable responses preserve network indices',()=>{
  const actor={entity:{id:'7',life:3,name:'Guide'}};
  const actors=new Map([['7',actor],['8',{entity:{id:'8',life:1,name:'Guide'}}]]);
  assert.equal(speakerActor(actors,{id:'7',life:3}),actor);
  assert.equal(speakerActor(actors,{id:'7',life:1}),undefined);
  assert.equal(speakerActor(actors,{id:'9',life:3}),undefined);
  const state={choices:['','First','  ','Second']};
  assert.deepEqual(replyOptions(state),[{label:'First',index:1},{label:'Second',index:3}]);
  assert.deepEqual(replyOptions({...state,waiting:true}),[]);
  assert.deepEqual(replyOptions({...state,final:true}),[]);
  assert.deepEqual(replyOptions({...state,final:true,endLabel:'Farewell'}),[{label:'Farewell',end:true}]);
});

test('ground bubbles flank the moving head, keep the face visible and fit narrow screens and corners',()=>{
  for (const [width,height] of [[1440,900],[1024,700],[720,470],[390,844],[320,510],[667,320]]) {
    for (const x of [5,width/4,width/2,width-5]) for (const y of [6,140,height/2,height-5]) {
      for (const answers of [true,false]) {
        const space=bubbleSpace({x,y,width,height,radius:38},answers);
        const line={width:space.speechWidth,height:space.speechHeight};
        const choices=answers?{width:space.replyWidth,height:space.replyHeight}:{width:0,height:0};
        const {sx,sy,rx,ry,tail}=bubblePositions(space,line,choices);
        assert.ok(sx>=0 && sx+line.width<=width && sy>=0 && sy+line.height<=height);
        if (!answers) continue;
        assert.ok(rx>=0 && rx+choices.width<=width && ry>=0 && ry+choices.height<=height);
        assert.ok(sx+line.width<=rx || sy+line.height<=ry || ry+choices.height<=sy);
        if (width>=1024 && x===width/2) {
          assert.equal(tail,'right');
          assert.ok(sx+line.width<x-38 && rx>x+38);
        }
      }
    }
  }
});

test('a scripted page can suspend conversation replies without changing their owner or token',()=>{
  const {act,send,last,packets}=encounter();
  send({type:'npcStart',id:'7'});
  send({type:'npcText',value:'Which gate?'});
  send({type:'npcChoices',choices:['East','West']});
  const line=last();
  send(input);
  assert.throws(()=>act('respond',line.token,{index:1}),{code:'expired'});
  send({type:'pageClose',page:input.page});
  act('respond',line.token,{index:1});
  assert.equal(last().waiting,true);
  assert.deepEqual(replyOptions(last()),[]);
  assert.equal(packets.length,1);
  send({type:'npcStop',id:'7',prose:'',response:''});
  assert.equal(last().type,'windowClose');
});
