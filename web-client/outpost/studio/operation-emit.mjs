// The only source generator for server release data. JDK source encoding,
// string escape interpretation and code fragments never depend on mod content.
import { fingerprint as publicId } from '../host/sign.mjs';
import { check, compare, digest, fingerprint } from './content-source.mjs';
import { available, collectProjects, maxSignedBytes, resolveRelease, retirementSet, schema } from './operation-plan.mjs';
import { catalogPath, inspectReaders, prepareSources } from './operation-sources.mjs';
import { compileExtensions } from './operation-extensions.mjs';
import { verifyRuleSources } from './operation-install.mjs';
import { pairedSource } from './operation-pair.mjs';
import { requirements } from '../admission.mjs';
import { stable } from '../../public/outpost/model.mjs';
import { hasHabitatSurvey } from '../../public/outpost/operations/extensions/geography/configuration.mjs';

function literal(value) {
  const bytes = Buffer.from(String(value), 'utf8');
  check(bytes.length > 0 && bytes.length <= 4096, 'A catalogue value exceeds its Java encoding limit.');
  return 'outpost_release.text("' + bytes.toString('hex') + '")';
}

// One initializer per entry, with independently bounded row length. Limits
// are checked on *all* entries during planning, before encoding.
function javaCatalog(program, root, additions) {
  const entries = [...program.entries.filter(entry => entry.destination === 'server'),...additions];
  check(new Set(entries.map(entry=>entry.id)).size === entries.length,'Duplicate server catalogue name.');
  const methods = entries.map(({id,capability,project,version,fingerprint:hash,values}, i) => {
    const fields = Object.entries(values).sort(([a],[b]) => compare(a,b));
    check(fields.length <= 32, 'Too many server fields for a single definition.');
    const rows = fields.map(([name, value]) => {
      const data = [name,...(Array.isArray(value) ? value : [value])];
      return '                { ' + data.map(literal).join(', ') + ' }';
    });
    const header = [id,capability,project,version,hash].map(literal).join(',\n            ');
    return `    private static outpost_release.Entry entry${i}()
    {
        return new outpost_release.Entry(
            ${header},
            new String[][] {
${rows.join(',\n')}
            });
    }`;
  });
  return Buffer.from(`package script.library;

// Operator-built Outpost data. Keep with its signed source review.
final class outpost_catalogue
{
    static String galaxy() { return ${literal(program.galaxy)}; }
    static long sequence() { return ${program.sequence}L; }
    static String release() { return ${literal(root)}; }

    private outpost_catalogue() {}

    static outpost_release.Entry[] entries()
    {
        return new outpost_release.Entry[] {
${entries.map((_,i) => '            entry'+i+'()').join(',\n')}
        };
    }
${methods.length ? '\n'+methods.join('\n\n')+'\n' : ''}}
`,'utf8');
}

function inventory(outputs) {
  return [...outputs].sort(([a],[b]) => compare(a,b)).map(([path,bytes]) =>
    ({ path,bytes:bytes.length,sha256:digest(bytes) }));
}

// The generated catalogue has its own approval and always changes.
export function readerDiff(before,after) {
  const old = new Map(before.map(row => [row.path,row.sha256]));
  const now = new Map(after.map(row => [row.path,row.sha256]));
  const paths = [...new Set([...old.keys(),...now.keys()])].sort(compare);
  return paths.filter(path => path !== catalogPath && old.get(path) !== now.get(path))
    .map(path => ({path,before:old.get(path) ?? null,after:now.get(path) ?? null}));
}

// Commit to all non-generated inputs before inserting a digest into the
// catalogue. The signed review also covers the exact generated Java file.
export async function assemble({documents, maintenance, policy, previous, key, dsrc, client, host, paired, receipt, packs = [], retire = false, extensions, nativeSource}) {
  const readers = inspectReaders(available,dsrc);
  check(!retire || (!documents.length && !packs.length),'Retirement cannot add projects.');
  const set = retire ? retirementSet(previous) : collectProjects(documents);
  const program = resolveRelease(set,maintenance,policy,previous,readers);
  verifyRuleSources(program.entries,readers.rules);
  const features = compileExtensions(program,readers,extensions,previous,nativeSource);
  // The temporary survey list must cover every signed marker policy, even
  // when a release also contains threshold-only provider configurations.
  const surveys = features.surveys ?? [];
  const expected = (extensions?.entries ?? []).filter(item =>
    item.feature === 'M480' && hasHabitatSurvey(item.configuration));
  check(fingerprint(expected.map(fingerprint).sort()) ===
    fingerprint(surveys.map(({item}) => fingerprint(item)).sort()),
    'Review the complete set of M480 survey datasets before generating the release.');
  const readerChanges = previous ? readerDiff(previous.readers,readers.inventory) : [];
  const { inputs,withdrawn,assets,templates,decorations,decorationHistory,outputs } =
    prepareSources(program,{dsrc,client,host},previous,packs,surveys);
  const pair = await pairedSource(program,paired,receipt,dsrc);
  const compiled = {
    schema, issuer:publicId(key), ...program, readers:readers.inventory, readerChanges, inputs, withdrawn, assets, templates,
    decorations, decorationHistory, pair, ...features.section
  };
  const rootSha256 = fingerprint({ ...compiled, data:inventory(outputs) });
  const path = 'dsrc/' + catalogPath;
  check(!outputs.has(path), 'The server catalogue is reserved.');
  const catalog = javaCatalog(program,rootSha256,features.catalog);
  check(catalog.length <= 3*1024**2,'Split the release to keep its generated Java source within 3 MiB.');
  outputs.set(path,catalog);
  const review = { ...compiled, rootSha256, files:inventory(outputs) };
  const publicPart = requirements(review);
  const length = publicPart ? Buffer.byteLength(stable(publicPart)) : 0;
  check(length <= 512*1024 - 128,'Split the required resources into a smaller galaxy enrollment.');
  check(Buffer.byteLength(stable(review)) + length <= maxSignedBytes - 2048,
    'The source review exceeds its signed document limit. Separate these definitions.');
  return {review, outputs};
}
