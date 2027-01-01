import { digest, list, oneOf, readField, token } from './fields.mjs';

const master = 'item/master_item/master_item';
export const decorationSchema = master + '#name';

// Series, exact suffix of the master key, concrete leaf, appearance stem, tier.
// No mounts, seating, client data files, title grants, pets or assembly parts.
export const decorationCatalogue = Object.freeze([
  [1, 'bas_relief', 'decorative_bas_relief', 'frn_tcg_palpatine_frieze', 4],
  [1, 'dooku_bust', 'decorative_dooku_bust', 'frn_tcg_dooku_bust', 4],
  [1, 'painting_jedi_crest', 'decorative_painting_jedi_crest', 'frn_all_tcg_painting_s02', 4],
  [1, 'painting_trooper', 'decorative_painting_trooper', 'frn_all_tcg_painting_s01', 4],
  [2, 'chon_bust', 'decorative_chon_bust', 'frn_tcg_chon_bust', 4],
  [2, 'painting_alliance_propaganda', 'decorative_painting_alliance_propaganda', 'frn_all_tcg_painting_s04', 4],
  [2, 'painting_darth_vader', 'decorative_painting_darth_vader', 'frn_all_tcg_painting_s05', 4],
  [3, 'darth_vader_obi_wan_diorama', 'decorative_darth_vader_obi_wan_diorama', 'frn_all_tcg_diorama_darthvsobi', 4],
  [3, 'emperor_palpatine_statuette', 'decorative_emperor_palpatine_statuette', 'frn_all_tcg_palpatine_statue', 4],
  [3, 'hoth_travel_advertisement', 'decorative_hoth_travel_advertisement', 'item_tcg_travel_add_hoth', 4],
  [3, 'mustafar_travel_advertisement', 'decorative_mustafar_travel_advertisement', 'item_tcg_travel_add_mustafar', 4],
  [3, 'swg_tcg_painting', 'decorative_swg_tcg_painting', 'frn_all_tcg_painting_s06_keyart', 4],
  [3, 'wampa_skin_rug', 'decorative_wampa_skin_rug', 'frn_all_tcg_wampa_rug', 4],
  [4, 'kashyyyk_travel_advertisement_02_01', 'decorative_kashyyyk_travel_advertisement', 'item_tcg_travel_add_kashyyyk', 4],
  [4, 'leia_and_r2_diorama_02_01', 'decorative_leia_r2_diorama', 'frn_all_tcg_diorama_leiaandr2', 4],
  [4, 'tatooine_travel_advertisement_02_01', 'decorative_tatooine_travel_advertisement', 'item_tcg_travel_add_tatooine', 4],
  [5, 'galactic_hunters_poster', 'decorative_galactic_hunters_poster', 'frn_all_painting_galactic_hunters', 3],
  [5, 'mustafar_diorama', 'decorative_mustafar_diorama', 'item_mustafar_diorama', 4],
  [5, 'painting_jedi_techniques', 'decorative_jedi_forms_painting', 'frn_all_painting_jedi_techniques', 3],
  [5, 'theater_poster', 'decorative_theater_poster', 'frn_all_theater_poster_s01', 3],
  [5, 'trench_run_diorama', 'decorative_trench_run_diorama', 'item_deathstar_trench_diorama', 4],
  [6, 'han_greedo_diorama', 'diorama_han_greedo', 'frn_all_han_greedo_diorama', 4],
  [6, 'jedi_council_diorama', 'diorama_jedi_council', 'frn_all_jedi_council_diorama', 4],
  [7, 'lando_poster', 'painting_lando_poster', 'frn_all_lando_poster', 4],
  [8, 'glass_sculpture', 'decorative_bespin_glass_sculpture', 'frn_all_bespin_glass_sculpture', 4],
  [8, 'painting_hanleia', 'painting_han_leia', 'frn_all_painting_tcg8_hanleia', 4],
  [8, 'painting_victory', 'painting_tcg8_victory', 'frn_all_painting_tcg8_victory', 4],
  [8, 'painting_vintage', 'painting_tcg8_vintage', 'frn_all_painting_tcg8_vintage', 4],
  [8, 'painting_yoda', 'painting_tcg8_yoda', 'frn_all_painting_tcg8_yoda', 4],
  [8, 'shield_generator_blueprint', 'decorative_shield_generator_blueprint', 'item_shield_generator_blueprint', 4],
].map(row => Object.freeze(row)));

// A checkout may support a subset. Source review and both editors use the
// same names and leaves. Appearance pins are shared only for this roster.
export const decorationArchetypes = Object.freeze(decorationCatalogue.map(([series,suffix]) =>
  'item_tcg_loot_reward_series'+series+'_'+suffix));

// This is the closed set of source layouts understood by galaxy.table/1.
// Match both native header lines, including type case, defaults and enum labels.
// Lowercase names are declaration identifiers. Source spelling stays intact.
function sheet(kind, role, name, keyPattern, names, types, fields, reference = null) {
  const columns = names.split(' ');
  const formats = types.split(' ');
  const ids = columns.map(column => column.toLowerCase());
  const schema = name + '#' + ids[0];
  // The insert selects a reviewed declaration. "archetype" is a selector,
  // never a column supplied to the native master table.
  const insert = schema === decorationSchema;
  const validFields = insert
    ? kind === 'decoration' && role === 'server' && reference === 'pack' &&
      Object.keys(fields).length === 1 && fields.archetype === 'archetype'
    : Object.keys(fields).every(key => ids.indexOf(key) > 0);
  if (columns.length !== formats.length || new Set(ids).size !== ids.length || !validFields)
    throw new Error('Invalid installed table profile for ' + name + '.');
  return [schema, Object.freeze({
    kind, role, name, keyPattern, reference, operation: insert ? 'insert' : 'update', fields: Object.freeze(fields),
    columns: Object.freeze(columns), types: Object.freeze(formats), ids: Object.freeze(ids)
  })];
}

export const tableProfiles = Object.freeze(Object.fromEntries([
  sheet('beasts', 'server', 'beast/beasts', /^bm_[a-z0-9_]+$/,
    'beastType hashBeastType template mountTemplate palette_length minScale maxScale hue special_attack_family attribute_bonus_class notes',
    's[required] h s[required] s i[52] f[1] f[1] i s[predatory_cat] e(DEFENSE=0,DAMAGE=1,DODGE=2,BLOCK=3,NINJA=4,ARMOR_BREAK=5)[DEFENSE] s',
    { minscale: 'positive', maxscale: 'positive' }),
  sheet('incubator', 'server', 'beast/incubator_templates', /^appearance\/[a-z0-9_]+\.sat$/,
    'start_appearance harvestChance convert_item_template initial_template hash_initial_template mutated_template_1 hash_mutated_template_1 mutated_template_2 hash_mutated_template_2 mutated_template_3 hash_mutated_template_3 pcd_template_appearance incubator_template_appearance',
    's i[40] s s h s h s h s h s s',
    { harvestchance: 'percent', mutated_template_1: 'mutation', mutated_template_2: 'mutation', mutated_template_3: 'mutation' },
    'beasts'),
  sheet('fish', 'server', 'fishing/fish/fish_template', /^[a-z0-9_]+$/,
    'name template hueColor1 hueColor2 lengthNorm lengthMin lengthMax resourceType resourceNorm resourceMax resourceMin chumNorm trophyTemplate',
    's s[object/tangible/fishing/fish/fish_generic.iff] I[-1] I[-1] f f f s[seafood_fish] i i i I[1] s[trophy_generic.iff]',
    { lengthmin: 'positive', lengthnorm: 'positive', lengthmax: 'positive' }),
  sheet('hair', 'shared', 'customization/hair_assets_skill_mods', /^object\/tangible\/hair\/[a-z0-9_]+\/shared_[a-z0-9_]+\.iff$/,
    'SHARED_TEMPLATE PLAYER_TEMPLATE SKILL_MOD_VALUE AVAILABLE_AT_CREATION SERVER_TEMPLATE SERVER_PLAYER_TEMPLATE',
    's s i b s s', { skill_mod_value: 'nonnegative', available_at_creation: 'boolean' }),
  ...Array.from({ length: 9 }, (_, i) => sheet('vendor', 'server', 'item/vendor/tcg' + (i + 1) + '_vendor', /^[a-z0-9_]+$/,
    'item cash token0 token1 token2 token3 token4 class script note',
    's[none] i[0] i[0] i[0] i[0] i[0] i[0] i[0] s c', { cash: 'price' }, 'master_item')),
  sheet('decoration', 'server', master, /^item_op_[a-f0-9]{20}_[a-z][a-z0-9_]{0,34}$/,
    'name template_name type unique required_level required_skill creation_objvars charges tier value scripts version can_reverse_engineer string_name string_detail comments',
    's[unique] s e(weapon=1,armor=2,item=3,storyteller=4,object=5)[item] i[0] i s s i i i[0] s i[1] i[0] c c c',
    { archetype: 'archetype' }, 'pack')
]));

function valid(kind, value) {
  switch (kind) {
    case 'mutation': return /^object\/mobile\/beast_master\/bm_[a-z0-9_]+\.iff$/.test(value);
    case 'positive': {
      const n = Math.fround(Number(value));
      return /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value) && Number.isFinite(n) && n > 0;
    }
    case 'nonnegative': return /^(?:0|[1-9][0-9]*)$/.test(value) && Number(value) <= 2147483647;
    case 'price': return valid('nonnegative', value) && value !== '0';
    case 'percent': return valid('nonnegative', value) && Number(value) <= 100;
    case 'boolean': return value === '0' || value === '1';
    default: return false;
  }
}

// Derive the exact column set here so collision detection and emission agree.
// A native h column receives the symbolic source name, never a supplied CRC.
export function tableAuthorChanges(schema, key, fields) {
  const specs = tableOperation.fields;
  if (typeof schema !== 'string' || !Object.hasOwn(tableProfiles, schema)) throw new Error('Choose a reviewed table schema.');
  const profile = tableProfiles[schema];
  readField(specs.key, key, 'key');
  if (schema === decorationSchema) {
    if (!profile.keyPattern.test(key))
      throw new Error('Copy the generated item_op_ key from the decoration pack plan. Existing master items cannot be edited.');
    const pairs = readField(specs.fields, fields, 'fields');
    if (pairs.length !== 1 || !pairs[0].startsWith('archetype='))
      throw new Error('Supply only archetype= followed by the exact TCG master key in the reviewed pack.');
    const archetype = pairs[0].slice('archetype='.length);
    if (!decorationArchetypes.includes(archetype))
      throw new Error('Choose a supported decoration archetype from the TCG furniture inventory.');
    return { profile, changes: new Map([['archetype', archetype]]) };
  }
  if (!profile.keyPattern.test(key)) throw new Error('Use an exact native row key for ' + schema + '.');
  const changes = new Map();
  for (const pair of readField(specs.fields, fields, 'fields')) {
    const [name, value] = pair.split('=');
    if (!Object.hasOwn(profile.fields, name))
      throw new Error(schema + ' allows only ' + Object.keys(profile.fields).join(', ') + '.');
    if (changes.has(name)) throw new Error('Set ' + name + ' only once per row.');
    const rule = profile.fields[name];
    if (!valid(rule, value)) throw new Error('Invalid ' + rule + ' value for ' + name + ' in ' + schema + '.');
    changes.set(name, value);
    if (rule === 'mutation') changes.set('hash_' + name, value);
  }
  return { profile, changes };
}

export function tableChanges(v) {
  const result = tableAuthorChanges(v.schema, v.key, v.fields);
  const { profile } = result;
  const specs = tableOperation.fields;
  readField(specs.before, v.before, 'before');
  const roles = readField(specs.roles, v.roles, 'roles');
  const references = readField(specs.references, v.references, 'references');
  if (v.operation !== profile.operation || roles[0] !== profile.role)
    throw new Error(v.schema + ' requires ' + profile.operation + ' in the ' + profile.role + ' role.');
  if (!profile.reference && references.length) throw new Error('Leave references empty for ' + v.schema + '.');
  if (profile.reference && !references[0]?.startsWith(profile.reference + '='))
    throw new Error(profile.reference === 'pack' ?
      'Pin the reviewed pack declaration in references using pack= and its canonical SHA-256.' :
      'Pin the original ' + profile.reference + ' table in references.');
  return result;
}

export const tableOperation = {
  title: 'Edit a reviewed data row',
  detail: 'Update existing beast, incubator, fish, hair or TCG vendor values, or register a new decoration from a reviewed pack.',
  method: 'prepareTable', destination: 'builder',
  fields: {
    schema: oneOf(...Object.keys(tableProfiles)),
    key: token(/^[a-z0-9_]+(?:\/[a-z0-9_]+)*(?:\.(?:iff|sat))?$/, 256, 'Use the exact first-column value or the generated decoration key.'),
    operation: oneOf('update', 'insert'), before: digest(),
    fields: list(token(/^[a-z][a-z0-9_]*=[a-z0-9_./]+$/, 320, 'Use lowercase column=value for updates or archetype= followed by a reviewed TCG key for decoration inserts.'), 1, 4),
    references: list(token(/^(?:beasts|master_item|pack)=[0-9a-f]{64}$/, 76, 'Use target=SHA256 of the original linked sheet or pack=SHA256 of the reviewed declaration.'), 0, 1),
    roles: list(oneOf('server', 'shared'), 1, 1)
  },
  validate(v) { tableChanges(v); },
  writes(v) {
    const { profile, changes } = tableChanges(v);
    if (profile.operation === 'insert') return [['table', profile.role, profile.name, v.key, '*']];
    return Array.from(changes.keys(), name => ['table', profile.role, profile.name, v.key, name]);
  }
};
