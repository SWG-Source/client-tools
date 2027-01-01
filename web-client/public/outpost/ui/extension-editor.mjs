// JAFFM Outpost · An unsigned, in-memory desk for a galaxy operator.
// The directory is public. Opening private files requires a local tab.
// Nothing in this view starts a server, grants permissions or sends a file.
import { loadInterfaceGuide } from './interfaces.mjs';
import { openReleaseSnapshot } from './release-editor.mjs';
import { contracts, maintenanceFormat, parseDefinition, policyFormat, projectFormat, releaseIdentity } from '../operations/contracts.mjs';
import { makeDesk, checkBindings, checkPolicy } from '../operations/desk.mjs';
import { resolveEntries } from '../operations/release.mjs';
import { declaredFeature } from '../operations/extension-hosts.mjs';

const MiB = 1024*1024;
const pageSize = 8;
const tableSize = 8;
const state = { find:'', lane:'', filter:'', page:0, release:null, plan:null, editing:null, dirty:false };
const local = () => window.isSecureContext && ['http:', 'https:'].includes(location.protocol) &&
  /^(?:localhost|127(?:\.[0-9]{1,3}){3}|\[::1\])$/.test(location.hostname);
const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const words = x => x.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().trim().split(/\s+/);
const warn = event => { event.preventDefault(); event.returnValue = ''; };
function protect() {
  if (state.dirty || state.editing?.dirty) window.addEventListener('beforeunload',warn);
  else window.removeEventListener('beforeunload',warn);
}

async function read(file, maximum = 2*MiB) {
  requireValue(file && file.size > 0 && file.size <= maximum,
    'Select a nonempty '+(maximum === 2*MiB ? 'JSON file up to 2 MiB.' : 'policy up to 96 KiB.'));
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
}

async function releaseFiles(guide, files) {
  requireValue(files.length >= 3 && files.length <= 66 && files.reduce((n,f)=>n+f.size,0) <= 12*MiB,
    'Choose the creator projects, bindings and unsigned policy together. Use up to 64 projects and 12 MiB total.');
  const documents = [];
  let bindings, policy;
  for (const file of files) {
    const doc = parseDefinition(await read(file));
    if (doc?.schema === projectFormat) documents.push(doc);
    else if (doc?.schema === maintenanceFormat && !bindings) bindings = doc;
    else if (doc?.schema === policyFormat && !policy) policy = doc;
    else throw new Error('Select only creator projects, one set of bindings and one unsigned policy. Open the extension plan separately.');
  }
  requireValue(documents.length && bindings && policy,'Include at least one project, its bindings and the unsigned operator policy.');
  return {set:await makeDesk(contracts(guide),documents),bindings,policy};
}

async function releaseEntries(candidate) {
  requireValue(candidate,'Complete a policy in the release editor, or select the release files on this computer.');
  const {set,bindings,policy} = candidate;
  checkBindings(set,bindings);
  await checkPolicy(set,bindings,policy);
  const info = {...releaseIdentity(policy),sequence:policy.sequence};
  const entries = resolveEntries(set,bindings,policy,info);
  return {...info,entries};
}

function sourceButton(action,label,style='') {
  return `<button class="btn ${style}" type="button" data-op="${action}">${label}</button>`;
}

export function renderExtensions({link}) {
  return `<section class="extdesk" aria-labelledby="ext-title">
    <header class="ex-head">
      <div><span class="eyebrow">JAFFM Outpost · Creator tools</span><h1 id="ext-title">Galaxy extensions</h1></div>
      <div class="ex-actions">${link('interfaces?problem=decision','Interface browser','btn soft')}${link('guides/Extensions','Setup guide')}</div>
    </header>
    <p class="ex-intro">Find a gameplay rule, see which part of the game enforces it and choose how to configure it for your galaxy.</p>
    <div class="ex-notice" role="alert" tabindex="-1"></div>
    <div class="ex-status" role="status" tabindex="-1">Reading decisions…</div>
    <fieldset class="ex-body" aria-label="Extension workspace">
      <input hidden type="file" multiple data-read="release" accept=".json,application/json">
      <input hidden type="file" data-read="plan" accept=".json,application/json">
      <input hidden type="file" data-read="policy" accept=".txt,text/plain">
      <div class="ex-work"></div>
    </fieldset>
  </section>`;
}

export function bindExtensions(ctx) {
  const {root,esc,link,icon} = ctx;
  const host = root.querySelector('.extdesk');
  const el = selector=>host.querySelector(selector);
  const body = el('.ex-body'), panel = el('.ex-work');
  const controller = new AbortController();
  const signal = controller.signal;
  const visit = history.state?.outpostEntry, hash = location.hash;
  const current = () => !signal.aborted && host.isConnected && location.hash === hash && history.state?.outpostEntry === visit;
  const privateTab = local();
  const requested = ctx.route.split('/')[1];
  const notice = el('.ex-notice'), status = el('.ex-status');
  let guide, index, kit, selected, buildForm, busy = false;
  function statusText(text='') {
    notice.textContent = '';
    status.textContent = text;
  }
  function fail(reason) {
    if (!current()) return;
    status.textContent = '';
    notice.textContent = reason?.message || String(reason);
    notice.focus();
  }
  async function run(job) {
    if (!current() || busy) return;
    busy = true;
    body.disabled = true;
    statusText();
    try {
      const apply = await job();
      if (current()) {
        busy = false;
        body.disabled = false;
        if (typeof apply === 'function') apply();
      }
    } catch (error) { fail(error); }
    finally { busy = false; body.disabled = false; }
  }

  const optionalButton = (id, label, style='') => privateTab ? sourceButton(id,label,style) : '';
  function releaseBar() {
    if (!privateTab) return `<aside class="ex-local">Read all decisions here. To open private release files, use Outpost on <strong>localhost</strong> on your computer.</aside>`;
    const rel=state.release;
    const actions = rel ? `${sourceButton('plan','Open plan')}${sourceButton('export','Check and download','primary')}${sourceButton('clear','Clear files','soft')}` :
      `${sourceButton('tab','Use open release','primary')}${sourceButton('release','Open release files')}${link('release','Build a release','btn soft')}`;
    const count = state.plan?.entries.length || 0;
    const details = rel ? `<strong>${esc(rel.galaxy)} <span>·</span> ${esc(rel.release)}</strong>
      <p>Release ${rel.sequence} · ${count} planned · ${state.editing?.dirty ? 'Edit in progress' : state.dirty ? 'Unsaved changes' : 'Unsigned'}</p>` :
      `<strong>Set up a private plan</strong><p>Use a completed release from this tab or select projects, bindings and policy together.</p>`;
    return `<div class="ex-release"><div class="ex-release-title">${icon('layers')}<div>${details}</div></div>
        <div class="ex-actions">${actions}</div></div>`;
  }

  const matching = row => (state.release?.entries || []).filter(entry=>kit.acceptsOwner(row,entry));
  function results() {
    const terms=words(state.find);
    return guide.decisions.filter(row=>{
      if (state.lane && row.resolution.lane !== state.lane) return false;
      if (state.filter === 'available' && !matching(row).length) return false;
      if (state.filter === 'planned' && !state.plan?.entries.some(item=>item.feature === row.id)) return false;
      if (state.filter==='payments' && !kit.usesBank(row.id)) return false;
      if (state.filter==='external' && !state.plan?.entries.some(item=>item.feature===row.id &&
        kit.entryPoint(item.feature,item.configuration)==='service')) return false;
      if (Object.hasOwn(kit.routeTitles,state.filter) && kit.entryPoint(row.id)!==state.filter) return false;
      return terms.every(term=>row.search.includes(term));
    });
  }
  function resultPage() {
    const rows=results();
    const pages=Math.max(1,Math.ceil(rows.length/pageSize));
    state.page=Math.max(0,Math.min(state.page,pages-1));
    const lo=state.page*pageSize;
    return `<div class="ex-count" aria-live="polite">${rows.length ? (lo+1)+'–'+Math.min(lo+pageSize,rows.length)+' of '+rows.length : 'No matching decisions'}</div>
      <ol>${rows.slice(lo,lo+pageSize).map(row=>{
        const count = state.plan?.entries.filter(e=>e.feature === row.id).length ?? 0;
        return `<li><a href="#extensions/${row.id}" ${selected?.id === row.id ? 'aria-current="page"' : ''}>
          <small>${row.id} · ${esc(kit.laneTitles[row.resolution.lane])}${count ? ' · '+count+' planned' : ''}</small>
          <span>${esc(row.name)}</span></a></li>`;
      }).join('')}</ol>
      ${!rows.length ? sourceButton('reset','Show all decisions') : pages > 1 ?
      `<div class="ex-pager"><button data-page="-1" class="smallbtn" ${state.page ? '' : 'disabled'}>Previous</button>
        <span>${state.page+1} / ${pages}</span>
        <button data-page="1" class="smallbtn" ${state.page+1===pages ? 'disabled' : ''}>Next</button></div>` : ''}`;
  }

  function directory() {
    const options = [...Object.entries(kit.laneTitles)];
    return `<aside class="ex-list" aria-label="Find a decision">
      <label>Find a decision<input type="search" autocomplete="off" id="ex-query" maxlength="100" spellcheck="false" value="${esc(state.find)}" placeholder="Name, M number or rule"></label>
      <div class="ex-selects">
        <select aria-label="Subject" data-filter="lane"><option value="">All subjects</option>
          ${options.map(([k,v])=>`<option value="${k}" ${state.lane===k?'selected':''}>${esc(v)}</option>`).join('')}</select>
        <select aria-label="Show decisions" data-filter="filter">
          ${[['','All decisions'],...['control','read','event'].map(id=>[id,kit.routeTitles[id]]),
            ['payments','Payments'],...(state.release ? [['available','My release'],['planned','In plan'],['external','Needs an external service']] : [])]
            .map(([k,v])=>`<option value="${k}" ${state.filter===k?'selected':''}>${v}</option>`).join('')}
        </select>
      </div>
      <div class="ex-matches">${resultPage()}</div></aside>`;
  }

  function overview() {
    const lanes = Object.entries(kit.laneTitles);
    const purposes = {
      personal:'Character builds, survey records, tours and viewing controls',
      geography:'World boundaries, terrain, weather and travel',
      motion:'Vehicles, attachments, sensors and interception',
      social:'Permissions, events, relationships and queues',
      ledger:'Item ownership, payments, reservations and recovery'
    };
    return `<section class="ex-overview"><span class="eyebrow">86 decisions · 5 subjects</span>
      <h2>What are you adding?</h2>
      <p>Start with the behavior a player needs. You can read the decision and required game checks before opening a project.</p>
      <div class="ex-lanes">${lanes.map(([lane,title])=>{
        const rows=guide.decisions.filter(row=>row.resolution.lane===lane);
        return `<button data-lane="${lane}">
          <span class="ex-number">${rows.length}</span>
          <span><strong>${title}</strong><small>${purposes[lane]}</small></span>${icon('next')}</button>`;
      }).join('')}</div>
      <p class="ex-hint">An extension adds rules to an existing galaxy operation. The operator chooses the host and approves its settings before players can use it.</p>
    </section>`;
  }

  function externalSource(item) {
    return item.feature==='M480'
      ? 'Add the five survey table digests to use a marker, or keep the external survey provider.'
      : 'Choose Add flight settings to use the installed controller, or keep the external provider.';
  }

  function decision(row) {
    const r = row.resolution;
    const hosts = kit.featureRoute(row.id);
    const route = kit.entryPoint(row.id);
    const service = route === 'service';
    const note = kit.connectionNote(row.id);
    const external = (state.plan?.entries ?? []).map((item,at)=>({item,at}))
      .filter(({item})=>item.feature===row.id && kit.entryPoint(row.id,item.configuration)==='service');
    const eligible = matching(row);
    const declaration=kit.declarationId(row.id);
    const project=declaration??row.review.owner;
    const startLink=link('definitions/new/'+project,declaration?'Declare '+row.id:'Add the operation','btn soft');
    return `<article class="ex-decision">
      <div class="ex-crumbs"><a href="#extensions">All decisions</a><span>·</span><span>${esc(kit.laneTitles[r.lane])}</span><code>${row.id}</code></div>
      <h2 tabindex="-1" id="ex-choice">${esc(row.name)}</h2>
      <p class="ex-question">${esc(row.review.question)}</p>
      <p class="ex-answer">${esc(r.decision)}</p>
      <div class="ex-note"><h3>${service ? 'A game service must supply the input' : esc(kit.routeTitles[route])}</h3>
        <p>${esc(r.integration)}</p>
        ${note ? `<p>${esc(note)}</p>` : ''}
        ${service ? `<p>Keep this rule inactive until the service is connected. ${link('guides/'+kit.laneTitles[r.lane],'Read the integration requirements','ex-service-link')}</p>` : ''}
      </div>
      ${external.length ? `<div class="ex-note">
        <h3>Using an external service in this plan</h3>
        <p>${esc(externalSource(external[0].item))}</p>
        ${external.map(({item,at})=>`<button data-edit="${at}" class="smallbtn">Edit ${esc(item.scope)}</button>`).join(' ')}
        ${link('guides/'+kit.laneTitles[r.lane],'View setup steps','ex-service-link')}</div>` : ''}
      <div class="ex-note"><h3>What the server checks</h3><p>${esc(r.implementation)}</p>
        <h3>Recovery</h3><p>${esc(r.recovery)}</p></div>
      <details class="ex-info">
        <summary>${hosts.length ? 'Host scripts and server methods' : 'Server methods and required caller'} · ${r.methods.length} ${r.methods.length === 1 ? 'method' : 'methods'}</summary>
        ${hosts.length ? `<ul>${hosts.map(item=>`<li>${esc(item.target)}<code>${esc(item.script)}</code>
          ${item.selector ? `<small>Entry selector <code>${esc(item.selector)}</code></small>` : ''}</li>`).join('')}</ul>` :
           '<p>The owning service must invoke the methods on real game events.</p>'}
        <ul>${r.methods.map(m=>`<li><code>${esc(m)}</code></li>`).join('')}</ul>
      </details>
      <div class="ex-evidence"><strong>In-game verification required</strong><p>${esc(row.review.evidence)}</p></div>
      <div class="ex-actions">${link('interfaces/'+row.review.owner,guide.byId.get(row.review.owner).name,'btn soft')}
        ${link('guides/'+kit.laneTitles[r.lane],'Field guide','btn soft')}${link('interfaces/'+row.id,'View example','btn soft')}</div>
      ${!privateTab ? '' : !eligible.length ? `<div class="ex-note">
        <h3>${state.release?'Add this feature to your release':'Start a galaxy project'}</h3>
        <p>${row.id==='M109' ? 'Declare M109 and select the Officer rally command. Sign each rally command separately.' :
          declaration ? 'Declare '+row.id+' in your project. If you already use the matching operation, you can bind to it instead.' :
          'This rule needs a real '+esc(row.review.owner)+' entry in the project.'}
          Prepare the release and open it here to configure the rule.</p>
        <div class="ex-actions">${startLink}${link('release','Prepare a release','btn soft')}</div></div>` :
        state.editing ? '' : `<div class="ex-note ex-setup"><p>${eligible.length} matching ${eligible.length===1?'entry':'entries'} in this release</p>
          ${optionalButton('add','Configure extension','primary')}</div>`}
    </article>`;
  }

  function unplanned() {
    const used = new Set(state.plan.entries.map(row=>row.binding));
    return state.release.entries.filter(owner=>declaredFeature(owner.capability) && !used.has(owner.id));
  }
  function planList() {
    if (!state.release) return '';
    const plan = state.plan;
    const edits = Object.entries(plan.changes);
    const unused = unplanned();
    return `<div class="ex-plan">
      <div class="ex-row"><h2 tabindex="-1">Release plan</h2><span class="ex-count">${plan.entries.length} / ${kit.maxExtensions} extensions</span></div>
      ${!plan.entries.length ? '<p>Nothing added. Select a matching decision to begin, or open an existing plan.</p>' : ''}
      ${unused.length ? `<details class="ex-note" open>
        <summary>${unused.length} ${unused.length===1?'declaration needs':'declarations need'} settings</summary>
        <p>Configure each one before the release check. You can save a draft at any point.</p>
        <ul>${unused.map(owner=>{
          const id=declaredFeature(owner.capability);
          return `<li><a href="#extensions/${id}">${esc(owner.id)} · ${esc(index.get(id).name)}</a></li>`;
        }).join('')}</ul>
      </details>` : ''}
      ${plan.entries.map((item,i)=>`<div class="ex-entry">
        <div><a href="#extensions/${item.feature}">${item.feature} · ${esc(index.get(item.feature).name)}</a>
          <small>${esc(item.binding)} · ${esc(item.scope)} · revision ${item.revision}</small>
          ${kit.entryPoint(item.feature,item.configuration)==='service' ?
            `<small>External service · ${esc(externalSource(item))}</small>` : ''}</div>
        <div class="ex-actions"><button class="smallbtn" data-edit="${i}">Edit</button><button class="smallbtn" data-delete="${i}">Remove</button></div>
      </div>`).join('')}
      ${!edits.length ? '' :
      `<h3>Migration decisions</h3><p>Use the approved migration and recovery identifiers for each earlier revision. Keep old fingerprints intact.</p>
        ${edits.map(([id,change],i)=>`<fieldset class="ex-block"><legend>${esc(id)}</legend>
          <code>${esc(change.before)}</code><div class="ex-fields">
            ${['migration','rollback'].map(k=>`<label>${k==='migration'?'Migration ID':'Recovery ID'}
              <input data-migration="${i}" data-column="${k}" spellcheck="false" maxlength="96" value="${esc(change[k]??'')}"></label>`).join('')}
          </div></fieldset>`).join('')}`}
      <p class="ex-hint">Keep the plan private. The command line checks revisions against the signed predecessor and binds the exact source files. Removing a row here leaves the live galaxy unchanged.</p>
      <div class="ex-actions">${sourceButton('export','Check and download','primary')}
        ${edits.length || unused.length ? sourceButton('worksheet','Save draft') : ''}${link('guides/Extensions','Release steps','btn soft')}</div>
    </div>`;
  }

  function fieldBlock(b,bi,draft) {
    const count=b.rows.length;
    const pages=Math.max(1,Math.ceil(count/tableSize));
    const p=Math.max(0,Math.min(draft.pages[bi]??0,pages-1));
    const lo=p*tableSize;
    const pager=pages===1?'':`<div class="ex-pager"><button type="button" class="smallbtn" data-block="${bi}" data-step="${p-1}" ${p?'':'disabled'}>Previous</button>
        <span>${lo+1}–${Math.min(count,lo+tableSize)} of ${count}</span><button type="button" class="smallbtn" data-block="${bi}" data-step="${p+1}" ${p+1===pages?'disabled':''}>Next</button></div>`;
    return `<fieldset id="ex-block-${bi}" class="ex-block" tabindex="-1">
      <legend>${esc(b.label)}</legend>${b.help?`<p>${esc(b.help)}</p>`:''}${pager}
      ${b.rows.slice(lo,lo+tableSize).map((row,n)=>{
        const ri=lo+n;
        return `<div class="ex-record">
          ${b.repeat ? `<div class="ex-row"><strong>Row ${ri+1}</strong>
            <div class="ex-actions">
              ${ri?`<button class="smallbtn" data-block="${bi}" data-up="${ri}" aria-label="Move row ${ri+1} up">Move up</button>`:''}
              <button type="button" class="smallbtn" data-block="${bi}" data-remove="${ri}">Remove</button>
            </div></div>` : ''}
          <div class="ex-fields">${b.fields.map((c,ci)=>`<label>
            <span>${esc(c.label||c.name)}</span>
            <input type="text" spellcheck="false" autocomplete="off" data-cell="${bi}-${ri}-${ci}" value="${esc(row[ci])}" maxlength="98304">
            ${c.help?`<small>${esc(c.help)}</small>`:''}
          </label>`).join('')}</div>
        </div>`;
      }).join('')}
      ${b.repeat ? `<button type="button" class="smallbtn" data-block="${bi}" data-append>Add row</button>` : ''}
    </fieldset>`;
  }

  function draftPanel(row) {
    const draft = state.editing;
    if (!draft) return '';
    if (row?.id !== draft.feature)
      return `<div class="ex-return">${link('extensions/'+draft.feature,'Continue editing '+draft.feature)}<p>Finish or discard this edit before starting another.</p></div>`;
    const matches=matching(row);
    return `<section class="ex-config" aria-labelledby="ex-setting">
      <div class="ex-row"><h2 id="ex-setting" tabindex="-1">${draft.at<0?'Configure':'Edit'} ${draft.feature}</h2>${sourceButton('discard','Cancel','soft')}</div>
      <label>Owner entry<select data-attr="binding" ${draft.at>=0?'disabled':''}>
        ${matches.map(o=>`<option value="${esc(o.id)}" ${o.id===draft.binding?'selected':''}>${esc(o.id)} · ${esc(o.version)}</option>`).join('')}
      </select><small>${esc(draft.owner.capability)} · ${draft.owner.capability===row.review.owner?'Operation':'Declaration'} in this release</small></label>
      <div class="ex-fields">
        <label>Save scope<input autocomplete="off" spellcheck="false" data-attr="scope" maxlength="31" value="${esc(draft.scope)}" ${draft.at>=0?'readonly':''}>
          <small>A unique, permanent name. Use lowercase letters, digits and underscores.</small></label>
        <label>Revision<input data-attr="revision" inputmode="numeric" maxlength="10" value="${esc(draft.revision)}">
          <small>Start at 1. The next approved change advances by one.</small></label>
      </div>
      <div class="ex-row ex-mode">
        <div class="ex-actions"><button class="smallbtn" data-view="fields" aria-pressed="${draft.mode==='fields'}">Fields</button>
          <button class="smallbtn" data-view="text" aria-pressed="${draft.mode==='text'}">Policy text</button></div>
        ${sourceButton('policy','Import text file','soft')}
      </div>
      ${draft.mode==='fields' && draft.form.upgrade ? `<div class="ex-note">
        <h3>Use the built-in flight controls</h3>
        <p>This version relies on an external service. Keep it as it is, or add the missing settings.
          Your existing values stay in place. Review the new fields and the revision before saving.</p>
        ${sourceButton('upgrade-motion','Add flight settings','soft')}</div>` : ''}
      ${draft.mode==='fields' ? draft.form.blocks.map((b,bi)=>fieldBlock(b,bi,draft)).join('') :
      `${draft.paused ? `<div class="ex-return"><p>${esc(draft.paused.reason)} Your unfinished fields are saved in this tab. The text below starts from the last complete policy.</p>${sourceButton('restore','Restore unfinished fields','soft')}</div>` : ''}
        <label>Policy file<textarea spellcheck="false" autocomplete="off" data-attr="text" rows="14" maxlength="98304">${esc(draft.text)}</textarea>
        <small>UTF-8 with a line feed at the end of each line. Up to 96 KiB.</small></label>`}
      <div class="ex-row ex-accept"><span>${esc(row.name)}</span>
        <div class="ex-actions">${sourceButton('validate','Check fields')}${sourceButton('accept',draft.at<0?'Add to plan':'Save changes','primary')}</div></div>
    </section>`;
  }

  function focus(selector) {
    const element=selector && el(selector);
    if (!element) return;
    element.focus({preventScroll:true});
    element.scrollIntoView({block:'nearest'});
  }
  function draw(target,message='') {
    protect();
    statusText(message);
    panel.innerHTML=`${releaseBar()}
      <div class="ex-layout ${selected?'ex-selected':''}">
        ${directory()}
        <div class="ex-content">${selected ? decision(selected) : overview()}${draftPanel(selected)}${planList()}</div>
      </div>`;
    focus(target);
  }
  function refreshResults() {
    state.page=0;
    el('.ex-matches').innerHTML=resultPage();
  }
  function emptyPlan() {
    return {schema:kit.extensionFormat,entries:[],changes:{}};
  }
  function changed(what) {
    if (what === 'plan') state.dirty=true;
    else state.editing.dirty=true;
    protect();
    statusText();
    const subtitle=el('.ex-release-title p');
    if (subtitle && state.plan)
      subtitle.textContent=`Release ${state.release.sequence} · ${state.plan.entries.length} planned · Unsaved changes`;
  }
  function editable() {
    requireValue(state.release && privateTab,'Open a local release first.');
  }
  function finished() {
    editable();
    requireValue(!state.editing,'Save or cancel the current edit before changing the plan.');
  }
  function checkedPlan(plan, draft) {
    editable();
    return kit.inspectPlan(index,state.release.entries,plan,{draft});
  }
  function start(row,at=-1,bindingId=null) {
    editable();
    const owners=matching(row);
    const original=at<0?null:state.plan.entries[at];
    const binding=original?.binding ?? bindingId ?? owners[0]?.id;
    const owner=owners.find(item=>item.id===binding);
    requireValue(owner,'Choose a compatible entry in the release.');
    const text=original?.configuration ?? '';
    let form=null;
    try { form=buildForm(row,owner,text); }
    catch (error) {
      if (!text) throw error;
      // An exact, validated file is still editable when its original row
      // order cannot be represented by the structured fields.
    }
    state.editing={feature:row.id,at,binding,owner,scope:original?.scope??'',
      revision:String(original?.revision ?? 1),mode:form?'fields':'text',form,text,dirty:false,pages:[]};
    if (selected?.id!==row.id) ctx.go('extensions/'+row.id);
    else draw('#ex-setting');
  }
  function settings(draft) {
    return draft.mode==='fields'?draft.form.compose(draft.form.blocks):draft.text;
  }
  function applyText(text,fromFile) {
    const draft=state.editing;
    if (!fromFile && draft.paused && draft.paused.original===text) {
      draft.mode='fields';
      draft.paused=null;
      return draw('#ex-setting','Restored your unfinished fields.');
    }
    let form;
    try { form=buildForm(index.get(draft.feature),draft.owner,text); }
    catch (error) {
      if (!fromFile) throw error;
      // Import already verified this file. Preserve exact text if converting
      // to editable rows would change the bytes presented to the reviewer.
      form=null;
    }
    if (fromFile && draft.dirty && !window.confirm('Replace the current field values with this policy?')) return;
    if (!fromFile && draft.paused && !window.confirm('Replace your unfinished fields with the edited policy text?')) return;
    Object.assign(draft,{form,text,paused:null,mode:form?'fields':'text',pages:[]});
    if (fromFile) changed();
    draw('#ex-setting',form?'':'Kept the exact file in Policy text. Converting to fields would change it.');
  }
  function acceptDraft(save) {
    const draft=state.editing;
    requireValue(draft && draft.feature===selected?.id,'Choose the extension being edited.');
    const {feature,binding,scope,at}=draft;
    requireValue(/^[1-9][0-9]{0,9}$/.test(draft.revision),'Enter a positive whole-number revision.');
    const next={feature,binding,scope,revision:Number(draft.revision),configuration:settings(draft)};
    const plan={...state.plan,entries:state.plan.entries.slice()};
    plan.entries[at<0 ? plan.entries.length : at]=next;
    checkedPlan(plan,true);
    if (!save) {
      statusText('Field values and current ownership checks passed. Signed history and game checks are still required.');
      status.focus();
      return;
    }
    if (draft.paused && !window.confirm('Save this policy text and discard the unfinished field values?')) return;
    state.plan=plan;
    state.editing=null;
    changed('plan');
    draw('.ex-plan h2',feature+' saved to this tab. Download the plan to keep it.');
  }
  function exportPlan(worksheet) {
    finished();
    const plan=state.plan;
    if (!worksheet) {
      const pending=unplanned();
      if (pending.length) throw new Error('Configure '+pending[0].id+' before a full download. Use Save draft to keep partial work.');
    }
    const inspected=checkedPlan(plan,worksheet);
    if (!inspected.length && !Object.keys(plan.changes).length &&
        !window.confirm('Download an empty plan? When reviewed against an active predecessor, it requests removal of every extension.')) return;
    const value={...plan,entries:inspected.map(entry=>entry.item)};
    requireValue(new TextEncoder().encode(JSON.stringify(value)).length <= 2*MiB,'Reduce the plan to 2 MiB before saving.');
    ctx.save(worksheet?'extensions.draft.json':'extensions.json',value);
    state.dirty=false;
    draw(null,worksheet?'Draft download requested. Complete all declarations and migration decisions before review.' :
      'Private plan download requested. Confirm it was saved, then review its source and history with the command line.');
    status.focus();
  }
  function openFiles(kind,files) {
    if (!files.length || !privateTab) return;
    run(async ()=>{
      if (kind==='release') {
        const candidate=await releaseFiles(guide,files);
        const release=await releaseEntries(candidate);
        return ()=>installRelease(release);
      }
      editable();
      if (kind==='policy') {
        requireValue(state.editing,'Start editing a feature before importing its settings.');
        const text=await read(files[0],kit.maximumPolicy);
        kit.checkFeatureFile(selected,state.editing.owner,text);
        return ()=>applyText(text,true);
      }
      finished();
      const plan=parseDefinition(await read(files[0]));
      checkedPlan(plan,true);
      return ()=>{
        if (state.dirty && !window.confirm('Replace the unsaved plan with this file?')) return;
        state.plan=plan;
        state.dirty=false;
        draw('.ex-plan h2','Opened '+plan.entries.length+' extensions. Source and history still need review.');
      };
    });
  }
  function installRelease(release) {
    if (state.release && !window.confirm('Replace the release and its plan? Download any changes first.')) return;
    Object.assign(state,{release,plan:emptyPlan(),dirty:false,editing:null,filter:'available',lane:'',find:'',page:0});
    draw(null,'Loaded '+release.entries.length+' operations. Only decisions matching the release are listed.');
  }
  function blockAction(button) {
    const draft=state.editing;
    const bi=Number(button.dataset.block);
    const b=draft.form.blocks[bi];
    let target='#ex-block-'+bi;
    if (button.hasAttribute('data-step')) draft.pages[bi]=Number(button.dataset.step);
    else {
      requireValue(b.repeat,'Only repeatable groups can be changed.');
      if (button.hasAttribute('data-append')) {
        const count=draft.form.blocks.reduce((n,block)=>n+block.rows.length*block.fields.length,0);
        requireValue(count+b.fields.length <= kit.maximumPolicy,'This policy has too many fields.');
        target=`[data-cell="${bi}-${b.rows.length}-0"]`;
        draft.pages[bi]=Math.floor(b.rows.length/tableSize);
        b.rows.push(b.fields.map(()=>''));
      } else if (button.hasAttribute('data-up')) {
        const n=Number(button.dataset.up);
        [b.rows[n-1],b.rows[n]]=[b.rows[n],b.rows[n-1]];
        draft.pages[bi]=Math.floor((n-1)/tableSize);
      } else {
        const n=Number(button.dataset.remove);
        if (b.rows[n].some(Boolean) && !window.confirm('Remove this row of '+b.label+'?')) return;
        b.rows.splice(n,1);
        draft.pages[bi]=Math.min(draft.pages[bi]??0,Math.max(0,Math.ceil(b.rows.length/tableSize)-1));
      }
      changed();
    }
    draw(target);
  }
  function action(button) {
    const data=button.dataset;
    const draft=state.editing;
    if (data.page) {
      state.page+=Number(data.page);
      el('.ex-matches').innerHTML=resultPage();
      return focus('.ex-matches a');
    }
    if (data.lane || data.op==='reset') {
      Object.assign(state,{lane:data.lane||'',page:0,filter:'',find:''});
      return draw('#ex-query');
    }
    if (!privateTab) return;
    if (data.edit!==undefined) {
      finished();
      const at=Number(data.edit);
      return start(index.get(state.plan.entries[at].feature),at);
    }
    if (data.delete!==undefined) {
      finished();
      const at=Number(data.delete);
      const item=state.plan.entries[at];
      if (!window.confirm('Remove '+item.feature+' ('+item.scope+') from this plan?')) return;
      state.plan.entries.splice(at,1);
      changed('plan');
      return draw('.ex-plan h2','Removed from this draft. Rebuild the migration worksheet if this scope was previously active.');
    }
    if (data.block!==undefined) return blockAction(button);
    if (data.view) {
      if (!draft || data.view===draft.mode) return;
      if (data.view==='fields') return applyText(draft.text,false);
      try { draft.text=settings(draft); }
      catch (error) {
        draft.paused={original:draft.text,reason:error.message};
      }
      draft.mode='text';
      return draw('[data-attr="text"]');
    }
    switch (data.op) {
      case 'upgrade-motion':
        requireValue(draft?.mode==='fields' && draft.form?.upgrade,'Open a compatible flight plan first.');
        draft.form=draft.form.upgrade();
        draft.pages=[];
        changed();
        return draw('#ex-setting','Complete the new flight settings. Cancel to keep the original plan.');
      case 'tab':
        return run(async ()=>{
          const release=await releaseEntries(openReleaseSnapshot());
          return ()=>installRelease(release);
        });
      case 'plan': finished(); return el('[data-read="plan"]').click();
      case 'release': return el('[data-read="release"]').click();
      case 'restore':
        if (!draft?.paused) return;
        if (draft.text!==draft.paused.original && !window.confirm('Discard the edited text and restore your unfinished fields?')) return;
        draft.text=draft.paused.original;
        return applyText(draft.text,false);
      case 'policy': return el('[data-read="policy"]').click();
      case 'clear':
        if (!window.confirm('Clear the release, plan and unfinished extension edits from this tab?')) return;
        Object.assign(state,{release:null,editing:null,plan:null,dirty:false,filter:'',page:0});
        return draw(null,'Private extension files cleared from this workspace.');
      case 'add': finished(); return start(selected);
      case 'accept': return acceptDraft(true);
      case 'validate': return acceptDraft(false);
      case 'export': return exportPlan(false);
      case 'worksheet': return exportPlan(true);
      case 'discard':
        if (draft?.dirty && !window.confirm('Discard the unfinished edits to this extension?')) return;
        state.editing=null;
        return draw('#ex-choice');
    }
  }

  function field(target) {
    const data=target.dataset;
    if (target.id==='ex-query') {
      state.find=target.value;
      return refreshResults();
    }
    if (!privateTab) return;
    if (data.migration!==undefined) {
      Object.values(state.plan.changes)[Number(data.migration)][data.column]=target.value||null;
      return changed('plan');
    }
    if (data.cell!==undefined) {
      const [bi,ri,ci]=data.cell.split('-').map(Number);
      state.editing.form.blocks[bi].rows[ri][ci]=target.value;
      return changed();
    }
    if (['text','scope','revision'].includes(data.attr)) {
      state.editing[data.attr]=target.value;
      changed();
    }
  }
  body.addEventListener('input',event=>{
    if (!busy && current()) try { field(event.target); } catch (error) { fail(error); }
  },{signal});
  body.addEventListener('change',event=>{
    if (busy || !current()) return;
    const target=event.target;
    try {
      if (target.dataset.filter) {
        state[target.dataset.filter]=target.value;
        refreshResults();
      } else if (target.dataset.read) {
        const files=[...target.files];
        target.value='';
        openFiles(target.dataset.read,files);
      } else if (target.dataset.attr==='binding' && privateTab) {
        const draft=state.editing;
        if (draft.dirty && !window.confirm('Discard this edit and switch the operation?')) {
          target.value=draft.binding;
          return;
        }
        try { start(selected,-1,target.value); } catch (error) { target.value=draft.binding; throw error; }
      }
    } catch (error) { fail(error); }
  },{signal});
  body.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if (!button || !body.contains(button) || busy || !current()) return;
    event.preventDefault();
    try { action(button); }
    catch (error) { fail(error); }
  },{signal});

  run(async ()=>{
    status.textContent='Reading decisions…';
    const [source,api,scalar,geo]=await Promise.all([
      loadInterfaceGuide(signal),import('../operations/extensions.mjs'),
      import('../operations/extensions/scalar-form.mjs'),import('../operations/extensions/geography/form.mjs')
    ]);
    return ()=>{
      guide=source;
      kit=api;
      index=api.featureIndex(guide);
      selected=index.get(requested);
      buildForm=(row,owner,text)=>{
        const fields=kit.policyFields(row,owner);
        return row.resolution.lane==='geography' ? geo.geographyForm(row.id,fields,text) :
          scalar.scalarForm(row.resolution.lane,row.id,fields,text);
      };
      if (selected) {
        const where=results().findIndex(row=>row.id===selected.id);
        if (where>=0) state.page=Math.floor(where/pageSize);
      }
      draw(null,requested && !selected?'No decision with that ID. Choose one from the list.':'');
    };
  });
  return ()=>controller.abort();
}
