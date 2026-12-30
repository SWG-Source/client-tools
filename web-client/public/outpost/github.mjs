/**
 * JAFFM Outpost public GitHub intake. This file does not download a source archive,
 * run repository scripts, create an account connection, or write a deployment.
 */
function sourceLinks(input) {
  const s = String(input).slice(0, 32768).replace(/\\([:/#*])/g, '$1')
  const candidates = [...s.matchAll(/(?:^|[\s(<\[*])https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,100})(?=[\s)*>\]?#/]|$)/gi)]
  const unique = new Set(), pins = new Set()
  let needsRevision = false
  for (const match of candidates) {
    const [,owner,raw] = match
    const name = raw.replace(/\.+$/,'').replace(/\.git$/i,'')
    if (/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name)) unique.add(owner.toLowerCase()+'/'+name.toLowerCase())
    const suffix = s.slice(match.index + match[0].length)
    const path = suffix.match(/^\/(commit|tree|blob)\/([a-z0-9_-]+)/i)
    if (!path) continue
    if (/^[a-f0-9]{40}$/i.test(path[2])) pins.add(path[2].toLowerCase())
    else if (path[1].toLowerCase() === 'commit' || /^[a-f0-9]{7,39}$/i.test(path[2])) needsRevision = true
  }
  if (unique.size !== 1) throw Error(unique.size ? 'Paste just one GitHub repository link.' : 'Use the public GitHub project link or paste a post containing one.')
  return { repository: [...unique][0], pins, needsRevision }
}

export function repositoryFromText(input) {
  return sourceLinks(input).repository
}

export function reviewTarget(input, revision = '') {
  const { repository, pins, needsRevision } = sourceLinks(input)
  const supplied = revision.trim().toLowerCase()
  if (supplied && !/^[0-9a-f]{40}$/.test(supplied)) throw Error('Enter a full 40-character commit SHA.')
  if (supplied && pins.size && !pins.has(supplied)) throw Error('The SHA differs from the link. Correct the SHA or paste the repository root to check a different revision.')
  if (!supplied && pins.size > 1) throw Error('This post contains multiple revisions. Enter the full SHA of the one you want to check.')
  if (!supplied && needsRevision) throw Error('This link has an incomplete commit ID. Enter its full SHA to continue.')
  return { repository, revision: supplied || [...pins][0] || '' }
}

export function savedReference(data) {
  const names = (rows, limit) => Array.isArray(rows) && rows.length <= limit && rows.every(s => typeof s === 'string')
  const counts = (rows, total, truncated) => total === undefined && truncated === undefined ||
    Number.isSafeInteger(total) && total >= rows.length && truncated === (total > rows.length)
  const valid = data?.format === 'outpost-github-intake/1' && data.installable === false &&
    typeof data.repository === 'string' && /^[A-Za-z0-9-]+\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(data.repository) &&
    data.url === 'https://github.com/' + data.repository && typeof data.revision === 'string' &&
    /^[a-f0-9]{40}$/.test(data.revision) && typeof data.observedAt === 'string' && Number.isFinite(Date.parse(data.observedAt)) &&
    names(data.files, 200) && counts(data.files, data.fileCount, data.filesTruncated) && names(data.signals, 32) &&
    Array.isArray(data.releaseSample) && data.releaseSample.length <= 8 && data.releaseSample.every(release =>
      typeof release?.tag === 'string' && Array.isArray(release.assets) && release.assets.length <= 50 &&
      counts(release.assets, release.assetCount, release.assetsTruncated) &&
      release.assets.every(asset => typeof asset?.name === 'string' && Number.isSafeInteger(asset.bytes) && asset.bytes >= 0))
  if (!valid) throw Error('Choose a JSON reference exported by Check a repository.')
  return data
}

export async function inspectRepository(input, revision = '', signal) {
  const { repository: requested, revision: suppliedRevision } = reviewTarget(input, revision)
  const api='https://api.github.com/repos/'+requested
  const read=async (path,cap=3000000)=>{
    const timeout = AbortSignal.timeout(20000)
    const result=await fetch(api+path,{headers:{Accept:'application/vnd.github+json'},redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',signal:signal && AbortSignal.any ? AbortSignal.any([signal,timeout]) : timeout})
    if (!result.ok) throw Error(result.status===404?'No public project was found at that URL.':result.status===403||result.status===429?'GitHub access is limited. Retry later or open the saved record.':'GitHub returned HTTP '+result.status+'.')
    if(Number(result.headers.get('content-length')||0)>cap)throw Error('Metadata exceeds the review limit.')
    const reader=result.body.getReader(),decoder=new TextDecoder()
    let size=0,value=''
    for(;;){
      const chunk=await reader.read()
      if(chunk.done)break
      size+=chunk.value.byteLength
      if(size>cap){await reader.cancel();throw Error('Metadata exceeds the review limit.')}
      value+=decoder.decode(chunk.value,{stream:true})
    }
    return JSON.parse(value+decoder.decode())
  }
  const repo=await read('')
  if(!repo.full_name||repo.full_name.toLowerCase()!==requested||repo.private||!Number.isSafeInteger(repo.id)) throw Error('Project identity changed. Review its current owner and URL.')
  const [commit,releases]=await Promise.all([read('/commits/'+(suppliedRevision||encodeURIComponent(repo.default_branch))),read('/releases?per_page=8')])
  if(!/^[a-f0-9]{40}$/.test(commit.sha)||!commit.commit?.tree?.sha||(suppliedRevision&&commit.sha!==suppliedRevision))throw Error('The requested revision was not resolved.')
  const tree=await read('/git/trees/'+commit.commit.tree.sha)
  if(tree.truncated||tree.sha!==commit.commit.tree.sha)throw Error('The file listing is incomplete. Review it in GitHub.')
  const entries=tree.tree.map(e=>e.path).sort()
  const seen=new Set(entries.map(s=>s.toLowerCase()))
  const signals=['art','database','java','native','build.py','install.md','license','outpost.json','mod.json'].filter(s=>seen.has(s))
  const coordinated=signals.some(k=>['database','java','native'].includes(k))
  const versions = releases.filter(r => !r.draft).map(r => {
    const assets = r.assets || []
    return {
      id: String(r.id), tag: String(r.tag_name), preview: Boolean(r.prerelease),
      assetCount: assets.length, assetsTruncated: assets.length > 50,
      assets: assets.slice(0, 50).map(a => ({id:String(a.id),name:String(a.name),bytes:a.size,digest:a.digest||null}))
    }
  })
  return {format:'outpost-github-intake/1',observedAt:new Date().toISOString(),id:String(repo.id),repository:repo.full_name,
    url:'https://github.com/'+repo.full_name,branch:repo.default_branch,revision:commit.sha,tree:tree.sha,archived:repo.archived,
    files:entries.slice(0,200), fileCount:entries.length, filesTruncated:entries.length > 200,
    signals,releaseSample:versions,kind:coordinated?'operator review':versions.length?'release review':'source review',
    status:'private reference',ownerConfirmed:false,licenseReviewed:false,installable:false,gameplay:'untested'}
}
