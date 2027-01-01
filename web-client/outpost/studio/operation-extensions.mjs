// Private operator decisions live beside the existing 64 interfaces. Projects,
// public listings and player admission cannot grant these permissions.
import { exact, id, readField, digest as shaField } from '../../public/outpost/operations/fields.mjs';
import { boundedArray } from '../../public/outpost/operations/contracts.mjs';
import { extensionCapability, extensionFormat, extensionScope, revisionType, maxExtensions,
  maximumPolicy, maximumTotal, checkFeatureChanges, connectionNote, entryPoint, featureRoute, inspectPlan, laneTitles
} from '../../public/outpost/operations/extensions.mjs';
import { hasHabitatSurvey } from '../../public/outpost/operations/extensions/geography/configuration.mjs';
import { needsMotionOwner } from '../../public/outpost/operations/extensions/motion/configuration.mjs';
import { acceptsOwner, isDeclaration } from '../../public/outpost/operations/extension-hosts.mjs';
import { check, compare, digest, fingerprint } from './content-source.mjs';
import { componentNames, decisions, requiredComponents, requiredIds, requiresFlightSource } from './operation-feature-sources.mjs';

// Previous approvals remain readable as migration inputs. They never grant
// a new placement or satisfy the current source comparison by themselves.
const previousMarker = 'outpost-feature-review/1';
const marker = 'outpost-feature-review/2';
const hash = shaField();
const name = id(160);
const order = (a,b) => compare(a.id,b.id);

function decisionPin(row) {
  // Rewording instructions or an evidence checklist alone does not move save data.
  const {decision,lane,methods} = row.resolution;
  return fingerprint({feature:row.id,owner:row.review.owner,rule:row.rule,decision,lane,methods,hosts:featureRoute(row.id)});
}

// Bound each Java constant by its encoded byte length, including non-ASCII
// glyphs. The original byte sequence is verified before the catalogue is built.
function chunks(text, original) {
  const parts = [];
  let part = '', size = 0;
  for (const point of text) {
    const n = Buffer.byteLength(point);
    if (size+n > 4096) {
      parts.push(part);
      part = '';
      size = 0;
    }
    part += point;
    size += n;
  }
  if (part) parts.push(part);
  check(parts.length > 0 && parts.length <= 32 && Buffer.from(parts.join('')).equals(original),
    'The policy does not fit in the signed Java entry.');
  return parts;
}

function priorState(previous) {
  return previous?.extensions ?? {entries:[],retired:[],retiredWrites:[]};
}

function remainingClaims(program, prior, after) {
  // Do not hand a retired physical object to another extension or a base write.
  const held = new Map(prior.retiredWrites);
  const active = new Map(after.map(row=>[row.id,row]));
  for (const before of prior.entries) {
    const next = active.get(before.id);
    for (const key of before.claims)
      if (!next?.claims.includes(key)) held.set(key,before.id);
  }
  const base = new Set((program.retiredWrites ?? []).map(([pin])=>pin));
  for (const row of program.entries) for (const write of row.writes) {
    const pin = fingerprint(write);
    check(!held.has(pin),row.id+' claims a resource previously reserved by an extension.');
    base.add(pin);
  }
  for (const row of after) for (const key of row.claims) {
    check(!base.has(key),row.id+' overlaps a current or retired base write.');
    check(!held.has(key) || held.get(key) === row.id,row.id+' overlaps another extension’s retired claim.');
    held.delete(key);
  }
  check(held.size <= 16384,'Review retired extension claims before adding another release.');
  return [...held].sort(([a],[b])=>compare(a,b));
}

function catalogRow(input, recorded) {
  const { parent, item, data } = input;
  const { id, fingerprint:pin, feature, scope, revision, owner, binding, bindingPin, configurationSha256 } = recorded;
  const values = { feature, scope, revision, owner, binding, bindingPin, configurationSha256,
    configuration:chunks(item.configuration,data) };
  if (recorded.handoff) {
    const {before,migration,rollback} = recorded.handoff;
    Object.assign(values,{previousPin:before,migration,rollback});
  }
  return { id, capability:extensionCapability, project:parent.project, version:parent.version, fingerprint:pin, values };
}

// The operator may request an unsigned migration worksheet. That operation
// never produces catalogue bytes or an approval. Only a subsequent complete
// review can consume the chosen migration and recovery IDs.
// Placement has no access to the original policy file. Sign the small
// subset of approved information it needs, including explicit API-only
// choices. Older approvals are readable but never gain a host implicitly.
const mechanical = new Set(['M420','M432','M442']);
function placementDetails({feature,configuration}) {
  if (mechanical.has(feature))
    return {mode:needsMotionOwner(feature,configuration) ? 'external' : 'installed'};
  if (feature === 'M480')
    return {mode:hasHabitatSurvey(configuration) ? 'installed' : 'external'};
  if (feature === 'M468') {
    const [,ports,seats] = configuration.split('\n');
    return {departure:ports.slice('ports='.length).split(',')[0],seats:seats.slice('seats='.length).split(',')};
  }
  return null;
}

function verifyPlacement(item) {
  if (!Object.hasOwn(item,'placement')) return;
  const value = item.placement;
  if (item.feature === 'M468') {
    exact(value,['departure','seats'],'Fare placement');
    boundedArray(value.seats,2,23,'Reserved seats');
    const ids = [value.departure,...value.seats];
    check(new Set(ids).size === ids.length && ids.every(n=>typeof n==='string' && /^[1-9][0-9]{0,18}$/.test(n)
      && BigInt(n)<=9223372036854775807n),'Use distinct, approved travel peers.');
    return;
  }
  exact(value,['mode'],'Source of observations');
  check((mechanical.has(item.feature) || item.feature==='M480') &&
    (value.mode === 'external' || value.mode === 'installed'),'Unexpected placement mode.');
}

export function compileExtensions(program, readers, plan, previous, nativeSource, worksheet = false) {
  const prior = priorState(previous);
  const declarations = program.entries.filter(e=>isDeclaration(e.capability));
  if (plan === undefined && !previous?.extensions && !requiredIds(program.entries,[],readers.inventory).size) {
    check(!declarations.length,'Supply the extension plan for the declared features.');
    check(!nativeSource,'Supply a feature plan with --native-source.');
    check(!worksheet,'Provide --extensions or a signed predecessor with extensions.');
    return {catalog:[],section:{}};
  }
  check(plan !== undefined || !prior.entries.length,
    'The previous release has active extensions. Supply the complete intended set, including explicit removals.');
  const document = plan ?? {schema:extensionFormat,entries:[],changes:{}};
  const inputs = inspectPlan(decisions,program.entries,document,{draft:worksheet});
  for (const owner of declarations) check(inputs.some(row=>row.parent.id===owner.id),
    'Configure '+owner.id+' in the full feature plan or remove that unused declaration.');
  const components = requiredComponents(requiredIds(program.entries,inputs.map(input=>input.row.id),readers.inventory),nativeSource);
  const reserved = new Set([...program.entries.map(e=>e.id),...program.retired]);
  const taken = new Map([...prior.retired,...prior.entries].map(row=>[row.scope,row.id]));
  const dropped = new Set(prior.retired.map(row=>row.id));
  const old = new Map(prior.entries.map(row=>[row.id,row]));
  for (const item of [...prior.entries,...prior.retired])
    check(!reserved.has(item.id),'A base entry has reused the extension ID '+item.id+'.');
  const catalog = [];
  const entries = [];
  const included = new Set();
  const next = new Map();
  for (const input of inputs) {
    const {id,item,row,parent,data,writes} = input;
    const {feature,scope} = item;
    check(!reserved.has(id) && !dropped.has(id) && (!taken.has(scope) || taken.get(scope) === id),
      'The extension ID or scope is reserved. Choose a new scope for '+id+'.');
    const route = readers.features.find(result => result.feature === feature);
    check(route?.sourceSha256 && !route.missing.length,feature+' requires all enrolled scripts, operations and event hooks.');
    const before = old.get(id);
    if (before) check(before.feature === feature && before.binding === parent.id && before.scope === scope &&
      before.owner === parent.capability,'Retire the old scope before binding a different feature or owner.');
    const placement = placementDetails(item);
    const pin = {
      ...(placement ? {placement} : {}),
      id, feature, scope, owner:parent.capability, binding:parent.id, bindingPin:parent.fingerprint,
      configurationSha256:digest(data), configurationBytes:data.length,
      definitionSha256:decisionPin(row),
      readerSha256:fingerprint([route.sourceSha256,components[feature] ?? []]),
      claims:writes.map(fingerprint).sort(compare)
    };
    if (before && ['M204','M271','M404'].includes(feature)) {
      check(before.claims.length === pin.claims.length && before.claims.every((key,i)=>key===pin.claims[i]),
        'Keep the same custody target for '+id+'. Settle the old journal and use a new scope for a different target.');
    }
    // A deliberate new revision can settle a full journal without weakening
    // its resource claim. Retain the last signed handoff across unchanged
    // releases so an offline actor can still migrate on returning.
    const changed = before && (item.revision === before.revision + 1 ||
      before.fingerprint !== fingerprint({...pin,revision:before.revision,handoff:before.handoff}));
    const revision = before ? before.revision + (changed ? 1 : 0) : 1;
    readField(revisionType,revision,'Extension revision');
    check(worksheet || item.revision === revision,
      'Use revision '+revision+' for '+id+'. Prepare an extension-changes worksheet to see the current pins.');
    if (feature === 'M490') {
      const predecessor = !before ? 'none' : changed ? before.fingerprint : before.handoff?.before ?? 'none';
      check(item.configuration.endsWith('migrateFrom='+predecessor+'\n'),
        'Set migrateFrom='+predecessor+' for '+id+' to preserve prior chart coverage.');
    }
    const handoff = changed ? document.changes[id] ?? null : before?.handoff ?? null;
    if (!worksheet && changed)
      check(handoff?.before === before.fingerprint,'Approve a migration and recovery step for '+id+'.');
    const record = {...pin,revision,handoff};
    record.fingerprint = fingerprint(record);
    next.set(id,record);
    entries.push(record);
    if (worksheet) continue;
    // Older inscription plans pin an actual string-table definition. Keep
    // their identities intact. New data-only declarations avoid the extra file.
    if (parent.destination !== 'server' && !included.has(parent.id)) {
      check(feature === 'M082' && parent.capability === 'galaxy.strings/1',
        'Only the approved inscription can embed a file definition.');
      included.add(parent.id);
      catalog.push(parent);
    }
    catalog.push(catalogRow(input,record));
  }

  const retiredWrites = remainingClaims(program,prior,entries);
  const changed = prior.entries.filter(row=>next.get(row.id)?.fingerprint !== row.fingerprint);
  if (worksheet) {
    return {
      schema:extensionFormat, entries:inputs.map(({id,item}) => ({...item,revision:next.get(id).revision})),
      changes:Object.fromEntries(changed.map(({id,fingerprint:before}) =>
        [id,{before,migration:null,rollback:null}]))
    };
  }
  exact(document.changes,changed.map(row=>row.id),'Extension migration decisions');
  const retired = prior.retired.slice();
  const migrations = changed.map(({id,scope,feature,fingerprint:before}) => {
    const action = document.changes[id];
    check(action.before === before,'Refresh the migration for '+id+' from its actual signed predecessor.');
    const after = next.get(id)?.fingerprint ?? null;
    if (!after) retired.push({id,scope,feature});
    return {id,...action,after};
  });
  check(retired.length <= 4096,'Review extension retirement history before continuing.');
  const extensions = {schema:marker,entries,retired:retired.sort(order),retiredWrites,migrations,components};
  verifyExtensions({...program,readers:readers.inventory,extensions});
  const surveys = inputs.filter(({item})=>item.feature==='M480' && hasHabitatSurvey(item.configuration))
    .map(({parent,item})=>({parent,item}));
  return {catalog,section:{extensions},surveys};
}

export function verifyExtensions(review) {
  const declarations = review.entries.filter(e=>isDeclaration(e.capability));
  if (!Object.hasOwn(review,'extensions')) {
    check(!declarations.length,'A declaration requires an approved feature plan.');
    check(!requiredIds(review.entries,[],review.readers).size,'Missing native geometry component.');
    return;
  }
  const spec = exact(review.extensions,['schema','entries','retired','retiredWrites','migrations','components'],
    'Signed extension review');
  const previousFormat = spec.schema === previousMarker;
  check(previousFormat || spec.schema === marker,'Unsupported extension review format.');
  boundedArray(spec.entries,0,maxExtensions,'Approved features');
  boundedArray(spec.retired,0,4096,'Retired scopes');
  boundedArray(spec.retiredWrites,0,16384,'Retired extension resources');
  boundedArray(spec.migrations,0,maxExtensions,'Feature migration history');
  for (const owner of declarations) check(spec.entries.some(row=>row.binding===owner.id),
    'Missing extension for '+owner.id+'.');
  const base = new Map(review.entries.map(entry=>[entry.id,entry]));
  const blocked = new Set([...base.keys(),...review.retired]);
  const reserved = new Set();
  const seen = new Set();
  const scopes = new Set();
  const live = new Map();
  const claims = new Set((review.retiredWrites ?? []).map(([pin])=>pin));
  for (const entry of review.entries) for (const w of entry.writes) claims.add(fingerprint(w));
  function register(row) {
    readField(name,row.id,'Signed extension name');
    check(decisions.has(row.feature) && typeof row.scope === 'string' && extensionScope.test(row.scope) &&
      row.id.endsWith('.ext.'+row.scope) && !scopes.has(row.scope) && !seen.has(row.id) && !blocked.has(row.id),
      'Conflicting signed extension identities.');
    scopes.add(row.scope);
    seen.add(row.id);
  }
  let total = 0;
  for (const item of spec.entries) {
    exact(item,['id','feature','scope','owner','binding','bindingPin','revision','configurationSha256',
      'configurationBytes','definitionSha256','readerSha256','claims','fingerprint','handoff',
      ...(!previousFormat && (mechanical.has(item.feature) || ['M480','M468'].includes(item.feature))
        ? ['placement'] : [])],'Signed extension');
    verifyPlacement(item);
    register(item);
    const owner = base.get(item.binding);
    check(owner && owner.fingerprint === item.bindingPin && owner.capability === item.owner &&
      acceptsOwner(decisions.get(item.feature),owner) && item.id === owner.project+'.ext.'+item.scope,
      'The extension owner or fingerprint does not match.');
    readField(revisionType,item.revision,'Signed revision');
    if (item.revision === 1) check(item.handoff === null,'An initial revision cannot import a previous journal.');
    else {
      checkFeatureChanges({[item.id]:item.handoff});
      check(item.handoff.before !== item.fingerprint,'A migration needs a different predecessor.');
    }
    for (const k of ['bindingPin','configurationSha256','definitionSha256','readerSha256','fingerprint'])
      readField(hash,item[k],k);
    const {fingerprint:pin,...record} = item;
    check(fingerprint(record) === pin && Number.isSafeInteger(item.configurationBytes) &&
      item.configurationBytes > 0 && item.configurationBytes <= maximumPolicy,'Invalid signed feature pin or size.');
    total += item.configurationBytes;
    for (const key of boundedArray(item.claims,0,128,'Exclusive feature resources')) {
      readField(hash,key,'Extension write digest');
      check(!claims.has(key),'Overlapping extension resources.');
      claims.add(key);
    }
    live.set(item.id,pin);
  }
  check(total <= maximumTotal,'Combined extension policies exceed their limit.');
  for (const item of spec.retired) {
    exact(item,['id','scope','feature'],'Retired feature');
    register(item);
    reserved.add(item.id);
  }
  for (const pair of spec.retiredWrites) {
    boundedArray(pair,2,2,'Retired write');
    const [pin,owner] = pair;
    readField(hash,pin,'Retired write digest');
    check(seen.has(owner) && !claims.has(pin),'Inconsistent feature write history.');
    claims.add(pin);
  }
  const changed = Object.create(null);
  for (const item of spec.migrations) {
    exact(item,['id','before','after','migration','rollback'],'Migration receipt');
    const {id,after,...action} = item;
    check(!Object.hasOwn(changed,id) && (reserved.has(id) ? after === null : live.has(id) && after === live.get(id)) &&
      action.before !== after && review.sequence > 1,'Invalid extension migration record.');
    if (live.has(id)) check(fingerprint(spec.entries.find(entry=>entry.id === id).handoff) === fingerprint(action),
      'The catalogue handoff does not match the migration record.');
    changed[id] = action;
  }
  checkFeatureChanges(changed);
  const required = [...requiredIds(review.entries,spec.entries.map(row=>row.feature),review.readers)]
    .filter(feature=>!(previousFormat && requiresFlightSource(feature)) && componentNames(feature).length);
  exact(spec.components,required,'Reviewed native components');
  for (const feature of required) {
    const files = componentNames(feature);
    const sources = boundedArray(spec.components[feature],files.length,files.length,'Native components');
    for (const [i,item] of sources.entries()) {
      exact(item,['path','bytes','sha256'],'Native input');
      readField(hash,item.sha256,'Native digest');
      check(item.path === files[i] && Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= 8*1024**2,
        'Unexpected native component.');
    }
  }
}

export function featurePlacement(review) {
  if (!review.extensions) return {};
  verifyExtensions(review);
  const extensions = review.extensions.entries.map(entry => {
    const row = decisions.get(entry.feature);
    check(review.extensions.schema !== previousMarker || !requiresFlightSource(entry.feature),
      'Migrate the previous flight approval and review the installed components for '+entry.feature+'.');
    check(entry.definitionSha256 === decisionPin(row),
      'Use the matching Outpost edition to place '+entry.feature+'.');
    const prefix = 'outpost.extensions.'+entry.scope+'.';
    const pins = {[prefix+'entry']:entry.id,[prefix+'pin']:entry.fingerprint};
    const owner = review.entries.find(candidate=>candidate.id === entry.binding);
    const v = owner.values;
    let reason = null;
    if (mechanical.has(entry.feature) && entry.placement?.mode !== 'installed')
      reason = 'This policy uses the external motion service. Approve the complete station or actuator settings before installing a native controller.';
    if (entry.feature === 'M480' && entry.placement?.mode !== 'installed')
      reason = 'The habitat rule has no installed survey. Supply a signed dataset and an approved marker to use the in-world inspection.';
    if (entry.feature === 'M468' && !entry.placement)
      reason = 'Approve the first port and all seat IDs before installing the payment counter.';
    if (entry.feature === 'M500' && (v.discovery !== 'public' || !v.objects.length))
      reason = 'The public station needs an eligible object in a public region.';
    if (entry.feature === 'M366' && !review.entries.some(e=>e.capability === 'galaxy.quest/1'))
      reason = 'Pair the faction service with a quest before installing a mission terminal.';
    if (entry.feature === 'M155' && ['dungeon1','adventure1'].includes(v.world))
      reason = 'The stock survey service excludes this scene.';
    const hosts = reason ? [] : featureRoute(entry.feature).map(({selector,...host})=>{
      const variables = ['explicit','stock'].includes(host.role) ? {...pins,...(selector ? {[selector]:entry.id} : {})} : {};
      if (entry.feature === 'M359' && host.role === 'listener') {
        variables[selector] = entry.id;
        host.requiredObjectIds = {'outpost.social.gallery.host':'The signed board for these two fighters'};
      }
      if (entry.feature === 'M109') variables['outpost.personal.ground.'+v.action]=entry.id;
      if (entry.feature === 'M210') {
        host.requiredObjectIds = {'outpost.personal.roomCell':'The exact player-house cell',
          'outpost.personal.roomOwner':'The actual house owner'};
        host.linkedObjects = {targets:'That cell and each approved furnishing',
          objectIds:{'outpost.personal.roomController':'This console'},
          furnishingsOnly:{'outpost.items.entry':entry.binding,'outpost.items.entryPin':entry.bindingPin}};
      }
      if (entry.feature === 'M492')
        host.requiredObjectIds = {'outpost.motion.courseShip':'The console’s actual containing ship'};
      if (entry.feature === 'M424') {
        variables['outpost.items.entry'] = entry.binding;
        variables['outpost.items.entryPin'] = entry.bindingPin;
        host.arrivalVariables = {'outpost.items.arrival':entry.binding,'outpost.items.arrivalPin':entry.bindingPin};
      }
      if (entry.feature === 'M500' || entry.feature === 'M480') variables['outpost.world.phase'] = v.phase;
      if (entry.feature === 'M468' && selector === 'outpost.ledgerUse')
        host.peers = [
          {target:'Departure port',id:entry.placement.departure,variables:{...pins}},
          ...entry.placement.seats.map(id=>({target:'Seat in the counter’s direct custody',id,variables:{...pins}}))
        ];
      if (entry.feature === 'M008' && host.role === 'explicit')
        host.optionalVariables = {'outpost.social.exhibit.entry':entry.id};
      if (entry.feature === 'M409' && host.target === 'Persistent vehicle control device')
        host.firstCommissionOnly = {'outpost.motion.commissionM409':entry.id};
      return {...host,variables};
    });
    // These authorizations belong to actors reached by a service, never to
    // the survey console. They add no menu or script to the player.
    const actors = entry.feature === 'M483'
      ? [{target:'Traveler returning after a thaw',variables:pins,methods:['outpost_geography_sky.thawReturn']}]
      : entry.feature === 'M496'
        ? [{target:'Original owner reclaiming a home',variables:pins,
            methods:['outpost_geography_release.reserveReclaim','outpost_geography_release.confirmReclaim']}]
        : [];
    return {
      id:entry.id,feature:entry.feature,name:row.name,scope:entry.scope,revision:entry.revision,
      ...(actors.length ? {serviceActors:actors} : {}),
      owner:entry.binding,ownerPin:entry.bindingPin,handoff:entry.handoff,guide:laneTitles[row.resolution.lane]+'.md',
      variables:pins,hosts,methods:row.resolution.methods,requirements:row.resolution.integration,
      entryPoint:entry.placement?.mode === 'external' ? 'service' : entryPoint(entry.feature),
      connectionNote:entry.placement?.mode === 'external' ? reason : connectionNote(entry.feature),
      components:componentNames(entry.feature),liveCheck:row.review.evidence,
      stage:reason || !hosts.length ? 'trusted-caller-required' : 'uninstalled',
      ...(reason ? {reason} : {}),gameplay:'unverified'
    };
  });
  return {extensions,retiredExtensions:review.extensions.retired,extensionMigrations:review.extensions.migrations};
}
