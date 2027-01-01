// This file belongs to the installed application. Only operators can approve an
// extension. A project cannot supply a class, a code path or a live observation.
import { exact, id, digest, integer, readField } from './fields.mjs';
import { acceptsOwner, bindingCapabilities, declarationId, policyFields } from './extension-hosts.mjs';
export { acceptsOwner, bindingCapabilities, declarationId, policyFields };
import { boundedArray } from './contracts.mjs';
import { checkGeography, hasHabitatSurvey } from './extensions/geography/configuration.mjs';
import { checkLedger } from './extensions/ledger/configuration.mjs';
import { checkMotion, needsMotionOwner } from './extensions/motion/configuration.mjs';
import { checkPersonal } from './extensions/personal/configuration.mjs';
import { checkSocial } from './extensions/social/configuration.mjs';

export const extensionFormat = 'outpost-feature-plan/1';
export const extensionCapability = 'galaxy.extension/1';
export const maxExtensions = 128;
export const maximumPolicy = 96 * 1024;
export const maximumTotal = 384 * 1024;
export const extensionScope = /^[a-z][a-z0-9_]{0,30}$/;
export const revisionType = integer(1,2147483647);
export const laneTitles = Object.freeze({
  geography:'Geography', ledger:'Ledger', motion:'Motion', personal:'Personal', social:'Social'
});
const checkLane = { geography:checkGeography, ledger:checkLedger, motion:checkMotion, personal:checkPersonal, social:checkSocial };
const bytes = new TextEncoder();
const verify = (ok, reason) => { if (!ok) throw new Error(reason); };
const board = new Set(['M008','M049','M082','M126','M178','M229','M231','M236','M237','M275','M279','M359','M393','M397']);
const counter = new Set(['M005','M017','M033','M036','M040','M072','M164','M187','M188','M190','M198','M204','M272','M404','M408','M468']);
const journals = {
  M035:'Carried invitation', M062:'Costume wearer', M064:'Original robe', M087:'Character',
  M098:'Production lot', M124:'Force donor', M271:'Quest author', M430:'Pilot'
};
const bank = new Map([
  ['M005','purchase control'], ['M187','auction service'], ['M188','purchase order service'],
  ['M190','barter service'], ['M198','remittance service'], ['M204','rent control'],
  ['M272','quest deposit service'], ['M468','travel service']
]);
const motion = {M377:'walker', M403:'skiff', M405:'sled', M409:'racer', M420:'flight', M424:'airlock',
  M431:'cannon', M432:'seeker', M433:'flight', M442:'flak', M491:'tractor', M492:'course', M494:'survey'};
const places = new Set(['M218','M466','M476','M478','M482','M483','M484','M485','M495','M496','M498','M500']);

export function featureIndex(guide) {
  const map = new Map();
  for (const row of guide.categories) {
    const {id,review,resolution:r} = row;
    if (!r) continue;
    verify(/^M\d{3}$/.test(id) && !map.has(id) && Object.hasOwn(checkLane,r.lane) &&
      row.interfaces.includes(review?.owner) && /^galaxy\.[a-z][a-z0-9-]*\/1$/.test(review.owner) &&
      r.methods?.length > 0 && r.methods.every(m=>/^outpost_[a-z0-9_]+\.[a-z][a-zA-Z0-9_]*$/.test(m)),
      'The installed interface guide has an incomplete decision.');
    map.set(id,row);
  }
  verify(map.size === 86,'Install the complete set of 86 operator decisions.');
  return map;
}

// Every selector points to one signed entry ID. Host and actor placement
// remain separate even when their guards share the same scope and pin.
export function featureRoute(feature) {
  const hosts = [];
  const on = (target, script, selector = null, role = 'explicit') => hosts.push({target,script,selector,role});
  if (board.has(feature)) on('Dedicated social board','outpost.systems.social_board','outpost.social.board.entry');
  if (feature === 'M008') on('Temporary exhibit model','outpost.systems.exhibit_projection',null,'automatic');
  if (feature === 'M126') on('Same performance venue','outpost.systems.ensemble',null,'owner');
  if (feature === 'M236') on('Same event host','outpost.systems.event_kiosk',null,'owner');
  if (feature === 'M244' || feature === 'M488') {
    if (feature === 'M244') on('Introduction card author','outpost.systems.social_card','outpost.social.card.entry');
    else on('Expedition member','outpost.systems.social_camp','outpost.social.camp.entry');
    on('Carried badge','outpost.systems.social_badge',null,'control');
  }
  if (feature === 'M359') on('Both registered fighters','outpost.systems.social_gallery','outpost.social.gallery.entry','listener');
  if (feature === 'M366') on('Faction mission issuer','outpost.systems.quest_terminal','outpost.social.supply.entry');
  if (feature === 'M214') {
    on('Reserved launch terminal','outpost.systems.civic_terminal','outpost.social.bay.entry');
    on('Same launch terminal','outpost.systems.reserved_launch',null,'owner');
    on('Departing ship','outpost.systems.launch_witness',null,'automatic');
  }
  if (counter.has(feature)) on(bank.has(feature) ? 'Persistent payment counter' : 'Dedicated counter or sealed container','outpost.ledger.counter','outpost.ledgerUse');
  if (Object.hasOwn(journals,feature)) on(journals[feature],'outpost.ledger.journal','outpost.ledgerJournal.'+feature);
  if (bank.has(feature)) on('Same counter host','outpost.ledger.account');
  if (feature === 'M005') on('Issued print','outpost.ledger.signature');
  if (feature === 'M463') {
    on('Vault building','outpost.world.geography_vault','outpost.geography.vault');
    on('Each participating cell','outpost.world.geography_vault','outpost.geography.vault');
  }
  if (feature === 'M465') on('Persistent instance manager','outpost.world.geography_hive','outpost.geography.hive');
  if (feature === 'M477') on('Traveler on foot','outpost.world.geography_ford','outpost.geography.ford');
  if (places.has(feature)) on('Exterior station','outpost.world.geography_station','outpost.geography.station');
  if (feature === 'M495' || feature === 'M498')
    on('Traveler','outpost.world.return_tracker',feature === 'M495' ? 'outpost.geography.moon' : 'outpost.geography.lift');
  if (Object.hasOwn(motion,feature)) {
    const target = {M377:'Active walker',M403:'Active skiff',M405:'Active two-surface hover mount',
      M409:'Freshly spawned unmounted racer',M420:'Wing-equipped ship',
      M431:'Firing ship',M432:'Missile launcher ship',M433:'Turning ship',M442:'Defending ship',M424:'Persistent departure airlock',M491:'Dynamic asteroid',
      M492:'Installed cargo ship console',M494:'Space comet'};
    if (feature === 'M409') on('Persistent vehicle control device','outpost.motion.racer','outpost.motion.M409');
    on(target[feature],'outpost.motion.'+motion[feature],'outpost.motion.'+feature);
  }
  if (feature === 'M133') on('Active Beast Master incubator','outpost.personal.incubator_notes','outpost.personalBatch');
  if (feature === 'M134') {
    on('Existing breeding station','systems.beast.base_incubator','outpost.ledgerIncubation','stock');
    on('Native egg','systems.beast.beast_egg',null,'automatic');
  }
  if (feature === 'M095') {
    on('Character','outpost.personal.fit','outpost.personal.fit');
    on('Single-slot wearable','outpost.personal.fit','outpost.personal.fit');
  }
  if (feature === 'M114') {
    on('Character','outpost.personal.counselor','outpost.personalPresets');
    on('Stock profession counselor','outpost.personal.counselor','outpost.personalPresets');
  }
  if (feature === 'M186') on('Bazaar buyer','outpost.personal.bazaar','outpost.personalBazaar');
  if (feature === 'M210') on('Persistent in-room console','outpost.personal.room','outpost.personal.M210');
  if (feature === 'M059') {
    on('Enrolled Image Designer','systems.image_designer.player_image_designer','outpost.social.salon.entry','stock');
    on('Same designer during the consultation','systems.image_designer.image_designer_response',null,'automatic');
  }
  if (feature === 'M178') on('Enrolled factory','structure.manufacture.manufacture','outpost.social.factory.entry','stock');
  if (feature === 'M109') on('Officer using the selected rally command','systems.combat.combat_actions',null,'stock');
  if (feature === 'M108') on('Defender','outpost.personal.guard','outpost.personalCounter');
  if (feature === 'M148') on('Licensed bounty hunter','outpost.personal.pursuit','outpost.personalProbe');
  if (feature === 'M155' || feature === 'M490') {
    const selector = feature === 'M155' ? 'outpost.personalSurvey' : 'outpost.personalChart';
    on('Surveyor','outpost.personal.records',selector);
    on('Carried survey tool','outpost.personal.field_notes',selector);
  }
  if (feature === 'M248') on('Contracted venue greeter','outpost.personal.guide','outpost.personalTour');
  if (feature === 'M434') on('Both enrolled pilots','outpost.personal.wingman','outpost.personalWingman');
  if (feature === 'M480') on('Stationary habitat survey marker','outpost.world.geography_habitat','outpost.geography.habitat');
  if (feature === 'M453') on('Powered indoor telescope','outpost.personal.lookout','outpost.personalLookout');
  return hosts;
}

// Describe how an installed rule is reached. A mod may require other services.
// Reports, lifecycle callbacks and bank settlement are all useful in their
// own right. None implies that an external producer has supplied its events.
const reports = new Set(['M087','M095','M098','M133','M155','M424','M480','M490','M492']);
const listeners = new Set(['M059','M109','M134','M148','M186','M420','M431','M432','M433','M442','M463','M465','M477','M491']);
export const routeTitles = Object.freeze({
  control:'Player control', read:'In-game inspection', event:'Game event',
  bank:'Bank callback', service:'Service API'
});
export const usesBank = feature => bank.has(feature);
export function entryPoint(feature, configuration) {
  if (configuration && (needsMotionOwner(feature,configuration) ||
    (feature==='M480' && !hasHabitatSurvey(configuration)))) return 'service';
  if (reports.has(feature) || places.has(feature)) return 'read';
  if (listeners.has(feature)) return 'event';
  return featureRoute(feature).length ? 'control' : 'service';
}

// A reply or report is only one end of a workflow. Show who initiates
// it in the editor, the feature description and the placement handoff.
export function connectionNote(feature) {
  if (bank.has(feature)) {
    const start = {
      M187:'Check the lot and confirm your bid at the auction counter.',
      M188:'Reserve the purchase order funds at the counter.',
      M190:'Both participants approve the exact barter before money moves.',
      M198:'Confirm the recipient and remittance at the counter.',
      M272:'Present the original quest publication and confirm the reward deposit.',
      M468:'Choose a fare at the signed departure port. Boarding and arrival require separate travel records.'
    }[feature] || 'Confirm the payment at the counter.';
    return start+' A debit receipt alone does not prove delivery. Check the destination credit and any outstanding settlement.';
  }
  if (feature==='M420') return 'Use the ship’s wing control. The server measures travel and checks the required components before it releases the lock.';
  if (feature==='M431') return 'The pilot gets a lead cue while two server observations remain fresh. Fired shots keep their own path.';
  if (feature==='M432') return 'Only the chosen launcher uses this guidance. Losing sight also clears the target warning.';
  if (feature==='M433') return 'The ship applies a shared yaw and pitch limit from its current speed. Install the flight script once if the wings also use it.';
  if (feature==='M434') return 'A pilot offers a visible contact to a group member. The other pilot must still see it when accepting. A handoff never fires a weapon.';
  if (feature==='M442') return 'Install on the defending ship. The nominated hull needs its own live crew and a real incoming missile.';
  if (feature==='M480') return 'The marker reads the five approved survey tables and current local conditions. Without a survey the habitat rule needs an external caller.';
  if (feature==='M087') return 'The journal shows saved sensor demand. Read actual power and capacity from the equipment service.';
  if (feature==='M098') return 'The journal shows tracked milk portions. The crafting service must confirm the debit when the recipe consumes them.';
  if (feature==='M186') return 'The listener records the search. The market service supplies the complete set of listings for that request.';
  return '';
}

function bindingHelp(row) {
  return 'For '+row.id+', choose a project entry of type '+bindingCapabilities(row).join(' or ')+'.';
}

export function checkFeatureChanges(changes, draft = false) {
  const keys = Object.keys(changes ?? {});
  exact(changes,keys,'Extension migrations');
  verify(keys.length <= maxExtensions,'Too many extension migrations.');
  for (const key of keys) {
    readField(id(160),key,'Previous extension ID');
    const item = exact(changes[key],['before','migration','rollback'],'Migration for '+key);
    readField(digest(),item.before,key+' · earlier fingerprint');
    for (const name of ['migration','rollback']) {
      if (draft && item[name] === null) continue;
      readField(id(),item[name],key+' · reviewed '+name+' ID');
    }
  }
}

// Retain exact text so importing, editing and exporting never normalizes a
// reviewed file. Per-feature readers own field order, units and constraints.
export function checkFeatureFile(row, binding, text) {
  verify(acceptsOwner(row,binding) && binding.values && typeof binding.id === 'string',
    bindingHelp(row));
  verify(typeof text === 'string' && text.endsWith('\n') && !/[\r\0\ufeff\p{Cs}]/u.test(text),
    'Use UTF-8, LF after every line and no BOM, CR, NUL or unpaired surrogates.');
  const data = bytes.encode(text);
  verify(data.length <= maximumPolicy,'Keep each extension within 96 KiB.');
  verify(checkLane[row.resolution.lane](row.id,data,policyFields(row,binding)) === true,'The policy was not accepted.');
  return data;
}

function claims(feature, binding, text) {
  const list = [];
  const add = (area, value) => {
    verify(typeof value === 'string' && value.length > 0, 'Missing an exclusive '+area+' identity.');
    list.push([area,value]);
  };
  const v = Object.fromEntries(text.slice(0,-1).split('\n').flatMap(s => {
    const n = s.indexOf('=');
    return n > 0 ? [[s.slice(0,n), s.slice(n+1)]] : [];
  }));
  if (board.has(feature)) add('social-board',v.host);
  if (feature === 'M059') add('salon-designer',v.host);
  if (feature === 'M244') add('card-author',v.host);
  if (feature === 'M488') add('camp-member',v.host);
  if (feature === 'M359') { add('gallery-fighter',v.left); add('gallery-fighter',v.right); }
  if (['M178','M214','M237','M397'].includes(feature)) add('reservation-role',v.host);
  if (feature === 'M214') add('launch-bay',v.host);
  if (feature === 'M366') add('mission-supply',v.host);
  if (feature === 'M236' || feature === 'M494') add('event-role',binding.values.objects);
  if (feature === 'M082') { add('ring-inscription',v.left); add('ring-inscription',v.right); }
  if (feature === 'M204') add('room-lease',v.room);
  if (feature === 'M404') add('physical-use',v.device);
  if (feature === 'M468') for (const seat of v.seats.split(',')) {
    add('physical-use',seat);
    add('capacity',seat);
  }
  if (feature === 'M271') add('collection-slot',v.slot);
  if (feature === 'M248') add('guided-tour',binding.values.contract);
  if (feature === 'M109') add('action',binding.values.action);
  if (feature === 'M453') add('lookout',v.station);
  if (feature === 'M133') add('incubator',v.station);
  return list;
}

export function inspectPlan(index, base, plan, {draft = false} = {}) {
  exact(plan,['schema','entries','changes'],'Private extension plan');
  verify(plan.schema === extensionFormat,'Use an Outpost feature plan, version 1.');
  boundedArray(plan.entries,0,maxExtensions,'Private extensions');
  checkFeatureChanges(plan.changes,draft);
  const owners = new Map(base.map(row=>[row.id,row]));
  const names = new Set(owners.keys());
  const scopes = new Set();
  const reserved = new Map();
  for (const row of base) for (const write of row.writes ?? [])
    reserved.set(JSON.stringify(write),row.id);
  let total = 0;
  return plan.entries.map((item, i) => {
    exact(item,['feature','binding','scope','revision','configuration'],'Extension '+(i+1));
    const { feature, binding, scope, revision, configuration } = item;
    try {
      const row = index.get(feature);
      verify(row,'Select a current extension decision.');
      const parent = owners.get(binding);
      verify(acceptsOwner(row,parent),
        bindingHelp(row));
      verify(typeof scope === 'string' && extensionScope.test(scope),
        'Use 1 to 31 lowercase letters, digits or underscores for the scope. Start with a letter.');
      readField(revisionType,revision,'Revision');
      const name = parent.project + '.ext.' + scope;
      verify(!scopes.has(scope) && !names.has(name),'The scope or entry ID is already in use.');
      scopes.add(scope);
      names.add(name);
      const data = checkFeatureFile(row,parent,configuration);
      total += data.length;
      verify(total <= maximumTotal,'Keep the combined policies within 384 KiB.');
      const writes = claims(feature,parent,configuration);
      for (const write of writes) {
        const key = JSON.stringify(write);
        verify(!reserved.has(key),'The same '+write[0]+' is already reserved by '+reserved.get(key)+'.');
        reserved.set(key,name);
      }
      return {id:name,item,row,parent,data,writes};
    } catch (error) {
      throw new Error('Extension '+(i+1)+' · '+error.message);
    }
  }).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// Structural aid for editors. Publication also requires the exact lane reader,
// the resolved owner, historical claims and the verified release chain.
export function extensionSchema(index) {
  const name = {type:'string',maxLength:96,pattern:'^[a-z][a-z0-9_.-]*$'};
  const shape = properties => ({type:'object',additionalProperties:false,
    required:Object.keys(properties),properties});
  const item = shape({
    feature:{type:'string',enum:[...index.keys()].sort()},
    binding:{type:'string',maxLength:95,pattern:'^[a-z](?:[a-z0-9]|-(?=[a-z0-9])){0,45}\\.[a-z][a-z0-9_-]{0,47}$'},
    scope:{type:'string',pattern:extensionScope.source,maxLength:31},
    revision:{type:'integer',minimum:revisionType.min,maximum:revisionType.max},
    configuration:{type:'string',minLength:1,maxLength:maximumPolicy,
      pattern:'^[^\\r\\u0000\\uFEFF]*\\n$',
      description:'Exact UTF-8 policy, including the last LF. The workspace also checks byte limits and the feature-specific format.'}
  });
  const changes = {type:'object',maxProperties:maxExtensions,
    propertyNames:{...name,maxLength:160},
    additionalProperties:shape({
      before:{type:'string',pattern:'^[0-9a-f]{64}$'},migration:name,rollback:name
    })};
  return {
    $schema:'https://json-schema.org/draft/2020-12/schema',
    $id:'extensions.schema.json',
    title:'Outpost private extension plan',
    description:'Completed operator input. Unfinished migration worksheets may still contain blanks.',
    ...shape({schema:{const:extensionFormat},entries:{type:'array',items:item,maxItems:maxExtensions},changes})
  };
}
