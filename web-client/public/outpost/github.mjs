/**
 * JAFFM Outpost public GitHub intake. This file does not download a source archive,
 * run repository scripts, create an account connection, or write a deployment.
 */
export function repositoryFromText(input) {
  const s = String(input).slice(0, 32768).replace(/\\([:/#*])/g, '$1')
  const candidates = [...s.matchAll(/(?:^|[\s(<\[*])https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,100})(?=[\s)*>\]?#/]|$)/gi)]
  const unique = new Set()
  for (const [,owner,raw] of candidates) {
    const name = raw.replace(/\.+$/,'').replace(/\.git$/i,'')
    if (/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name)) unique.add(owner.toLowerCase()+'/'+name.toLowerCase())
  }
  if (unique.size !== 1) throw Error(unique.size ? 'Paste just one GitHub repository link.' : 'Use the public GitHub project link or paste a post containing one.')
  return [...unique][0]
}
export async function inspectRepository(input, suppliedRevision = '') {
  const requested=repositoryFromText(input)
  if(suppliedRevision && !/^[0-9a-f]{40}$/.test(suppliedRevision)) throw Error('A pin must be a full commit SHA.')
  const api='https://api.github.com/repos/'+requested
  const read=async (path,cap=3000000)=>{
    const result=await fetch(api+path,{headers:{Accept:'application/vnd.github+json'},redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)})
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
  const versions=releases.filter(r=>!r.draft).map(r=>({id:String(r.id),tag:String(r.tag_name).slice(0,120),preview:Boolean(r.prerelease),assets:(r.assets||[]).slice(0,50).map(a=>({id:String(a.id),name:String(a.name).slice(0,140),bytes:a.size,digest:a.digest||null}))}))
  return {format:'outpost-github-intake/1',observedAt:new Date().toISOString(),id:String(repo.id),repository:repo.full_name,
    url:'https://github.com/'+repo.full_name,branch:repo.default_branch,revision:commit.sha,tree:tree.sha,archived:repo.archived,
    files:entries.slice(0,200),signals,releaseSample:versions,kind:coordinated?'operator review':versions.length?'release review':'source review',
    status:'private reference',ownerConfirmed:false,licenseReviewed:false,installable:false,gameplay:'untested'}
}
