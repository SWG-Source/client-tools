// Distant terrain level of detail, ported from the native client:
//   clientTerrain/ClientProceduralTerrainAppearance_LevelOfDetail.cpp (LOD)
//   sharedTerrain/TerrainQuadTree.cpp/.h                               (tree)
//   clientTerrain/ClientProceduralTerrainAppearance.cpp createClientChunk (chunk)
//   clientTerrain/ClientProceduralTerrainAppearance_ClientChunk.cpp     (tile fans)
//   clientTerrain/ClientProceduralTerrainAppearance_ShaderSet.cpp       (stitching)
//   sharedTerrain/TerrainGenerator.cpp _generateVertexPositions         (positions)
// Paths are under swg-nextgen/src/engine. Native arithmetic is single precision,
// so every step is rounded with Math.fround.
const f=Math.fround;

// TerrainQuadTree::Node neighbour and quadrant enums (TerrainQuadTree.h).
const NORTH=0, WEST=1, SOUTH=2, EAST=3;
const NORTH_FLAG=1, WEST_FLAG=2, SOUTH_FLAG=4, EAST_FLAG=8;
// Unit step towards each neighbour in chunk space; north is +z, east is +x
// (TerrainQuadTree::Node::findFirstRenderablePeerNeighbor dir_offsets).
const STEP=[[0,1],[-1,0],[0,-1],[1,0]];
// s_wombats[quadrant].outer: the parent's sides a child touches
// (NE=0, NW=1, SW=2, SE=3), LevelOfDetail.cpp and TerrainQuadTree.cpp.
const OUTER=[[NORTH,EAST],[NORTH,WEST],[SOUTH,WEST],[SOUTH,EAST]];
// ClientProceduralTerrainAppearanceTemplate: legacyMode=false, two pad poles
// below each chunk (see lib/terrain/index.js).
const ORIGIN_OFFSET=2;

// Native flag order is N,W,S,E; this module's public order is [n,e,s,w].
const toNesw=flags=>[!!(flags&NORTH_FLAG),!!(flags&EAST_FLAG),!!(flags&SOUTH_FLAG),!!(flags&WEST_FLAG)];
const fromNesw=l=>(l?.[0]?NORTH_FLAG:0)|(l?.[1]?EAST_FLAG:0)|(l?.[2]?SOUTH_FLAG:0)|(l?.[3]?WEST_FLAG:0);

// ---------------------------------------------------------------------
// Configuration

const FORBIDDEN_KEYS=new Set(['__proto__','constructor','prototype']);

// ConfigFile text: [Section] headers, key=value, '#' comments. Values keep
// every occurrence; ConfigFile::getKey* returns the last one.
export function parseCfg(text,into={}){
  if(!into||typeof into!=='object')into={};
  let section;
  for(let line of String(text??'').split(/\r?\n/)){
    line=line.trim();
    if(!line||line[0]==='#'||line[0]==='.')continue;
    const h=/^\[(.+)\]$/.exec(line);
    if(h){
      const name=h[1].trim();
      if(!name||FORBIDDEN_KEYS.has(name)){section=undefined;continue;}
      if(!Object.hasOwn(into,name))into[name]={};
      section=into[name];
      continue;
    }
    const eq=line.indexOf('=');
    if(!section||eq<0)continue;
    const k=line.slice(0,eq).trim();
    if(!k||FORBIDDEN_KEYS.has(k))continue;
    section[k]=line.slice(eq+1).trim();
  }
  return into;
}

// OptionManager::save writes FORM OPTN/0003 with BOOL (int8), FLT (float),
// INT (int32) chunks of value, section\0, name\0, version (little endian).
export function readLocalMachineOptions(buffer){
  if(!buffer||(!Buffer.isBuffer(buffer)&&!ArrayBuffer.isView(buffer)))return {};
  let b;
  try{b=Buffer.isBuffer(buffer)?buffer:Buffer.from(buffer.buffer,buffer.byteOffset,buffer.byteLength);}catch{return {};}
  const out={};
  const walk=(o,end,depth)=>{
    if(depth>512)return;
    while(o+8<=end){
      const tag=b.toString('latin1',o,o+4), n=b.readUInt32BE(o+4), d=o+8;
      const chunkEnd=Math.min(end,d+n);
      if(tag==='FORM'){if(d+4<=chunkEnd)walk(d+4,chunkEnd,depth+1);}
      else if(tag==='BOOL'||tag==='FLT '||tag==='INT '){
        const w=tag==='BOOL'?1:4;
        if(d+w>chunkEnd){o=d+n;continue;}
        const raw=tag==='BOOL'?b[d]!==0:tag==='FLT '?b.readFloatLE(d):b.readInt32LE(d);
        if(tag==='FLT '&&!Number.isFinite(raw)){o=d+n;continue;}
        const v=tag==='FLT '?(raw||0):raw;
        const s0=d+w, r1=b.subarray(s0,chunkEnd).indexOf(0);
        if(r1<0){o=d+n;continue;}
        const s1=s0+r1, r2=b.subarray(s1+1,chunkEnd).indexOf(0);
        if(r2<0){o=d+n;continue;}
        const n1=s1+1+r2;
        const sec=b.toString('latin1',s0,s1), key=b.toString('latin1',s1+1,n1);
        if(!FORBIDDEN_KEYS.has(sec)&&!FORBIDDEN_KEYS.has(key)){
          if(!Object.hasOwn(out,sec))out[sec]={};
          out[sec][key]=v;
        }
      }
      o=d+n;
    }
  };
  walk(0,b.length,0);
  return out;
}

const SECTION='ClientProceduralTerrainAppearance_LevelOfDetail';
const atof=v=>typeof v==='number'?v:typeof v==='boolean'?+v:(parseFloat(v)||0);
const atoi=v=>typeof v==='number'?Math.trunc(v):typeof v==='boolean'?+v:(parseInt(v,10)||0);
const bool=v=>typeof v==='boolean'?v:typeof v==='number'?(Number.isFinite(v)&&v!==0):/^(1|true|yes)$/i.test(String(v).trim());

// Resolves the parameters exactly as the native client does:
//   1. ConfigClientTerrain/ConfigClientGame defaults, which read their own
//      [ClientTerrain]/[ClientGame] keys.
//   2. LocalMachineOptionManager (local_machine_options.iff) values.
//   3. ConfigFile keys in the option's own section, which win over the iff
//      (OptionManager::findFloat calls ConfigFile::getKeyFloat last).
// cfgValues and localMachineOptions are {section: {key: value}} objects.
export function lodConfig(cfgValues={},localMachineOptions={}){
  const sources={};
  const cfg=(section,key)=>cfgValues?.[section]?.[key];
  // ConfigFile::getKey* with a compiled default.
  const key=(section,key,conv,def)=>cfg(section,key)!==undefined
    ?[conv(cfg(section,key)),`cfg [${section}] ${key}`]:[def,'default'];
  // LocalMachineOptionManager::registerOption: iff value, then ConfigFile.
  const option=(name,section,optKey,conv,[value,src])=>{
    const iff=localMachineOptions?.[section]?.[optKey];
    if(iff!==undefined){value=conv(iff);src=`local_machine_options.iff [${section}] ${optKey}`;}
    if(cfg(section,optKey)!==undefined){value=conv(cfg(section,optKey));src=`cfg [${section}] ${optKey}`;}
    sources[name]=src;
    return value;
  };
  const fixed=(name,[value,src])=>{sources[name]=src;return value;};
  // ConfigClientTerrain.cpp KEY_* defaults, registered as options in SECTION
  // by the LevelOfDetail constructor (ms_useHeightBias = !heightBiasDisabled).
  const [disabled,disabledSrc]=key('ClientTerrain','heightBiasDisabled',bool,true);
  const finiteOr=(v,def)=>(Number.isFinite(v)?v:def)||0;
  const finiteF32Or=(v,def)=>{const fv=f(v);return (Number.isFinite(fv)?fv:def)||0;};
  const config={
    threshold:finiteF32Or(option('threshold',SECTION,'threshold',atof,key('ClientTerrain','threshold',atof,4)),4),
    forceHighThreshold:finiteF32Or(option('forceHighThreshold',SECTION,'forceHighThreshold',atof,key('ClientTerrain','highLevelOfDetailThreshold',atof,4.5)),4.5),
    useHeightBias:option('useHeightBias',SECTION,'useHeightBias',bool,[!disabled,disabledSrc==='default'?'default (heightBiasDisabled true)':disabledSrc]),
    heightBiasFactor:finiteF32Or(option('heightBiasFactor',SECTION,'heightBiasFactor',atof,key('ClientTerrain','heightBiasFactor',atof,8)),8),
    heightBiasMax:finiteOr(option('heightBiasMax',SECTION,'heightBiasMax',atoi,key('ClientTerrain','heightBiasMax',atoi,50)),50),
    // computeDesiredLevelOfDetail / selectActualLevelOfDetail nextgen keys:
    // ConfigFile only, clamped to [0,50] and [0,8192].
    farTerrainDetailPercent:((v)=>Number.isFinite(v)?(Math.min(50,Math.max(0,v))||0):0)(fixed('farTerrainDetailPercent',key('ClientTerrain','farTerrainDetailPercent',atoi,0))),
    farTerrainRadius:((v)=>Number.isFinite(v)?(Math.min(8192,Math.max(0,v))||0):0)(fixed('farTerrainRadius',key('ClientTerrain','farTerrainRadius',atoi,0))),
    // ConfigClientGame KEY_FLOAT(cameraFarPlane, 8192); GroundScene::install
    // registers it as the [ClientGame] cameraFarPlane option.
    cameraFarPlane:finiteF32Or(option('cameraFarPlane','ClientGame','cameraFarPlane',atof,key('ClientGame','cameraFarPlane',atof,8192)),8192),
  };
  config.sources=sources;
  return config;
}

// ---------------------------------------------------------------------
// Chunk generation (createClientChunk)

const cacheOf=new WeakMap();
// Pole heights of a chunk of `size` leaf chunks: same pole count and pads as
// a leaf, distanceBetweenPoles = tileWidthInMeters * 0.5f * chunkSize and
// start = x * chunkWidthInMeters - originOffset * distanceBetweenPoles.
export function chunkHeights(terrain,x,z,size){
  if(!Number.isSafeInteger(size)||size<1||size>65536||!Number.isSafeInteger(x)||!Number.isSafeInteger(z))throw Error('Invalid chunk coordinates');
  if(size===1)return terrain.chunk(x,z);
  const {cw,d}=geometry(terrain,size);
  const xBase=f(x*cw), zBase=f(z*cw);
  if(!Number.isFinite(xBase)||!Number.isFinite(zBase))throw Error('Invalid chunk coordinates');
  let cache=cacheOf.get(terrain);
  if(!cache)cacheOf.set(terrain,cache=new Map());
  const key=`${size},${x},${z}`;
  let h=cache.get(key);
  if(h)return h;
  const x0=f(xBase-f(ORIGIN_OFFSET*d)), z0=f(zBase-f(ORIGIN_OFFSET*d));
  if(!Number.isFinite(d)||d<=0||!Number.isFinite(x0)||!Number.isFinite(z0))throw Error('Invalid chunk coordinates');
  h=terrain.generator.generate(x0,z0,terrain.poles,d,ORIGIN_OFFSET,ORIGIN_OFFSET+2*terrain.info.tilesPerChunk);
  if(cache.size>=4096)cache.delete(cache.keys().next().value);
  cache.set(key,h);
  return h;
}

function geometry(terrain,size){
  const cw=f(terrain.info.chunkWidth), tiles=terrain.info.tilesPerChunk;
  // ProceduralTerrainAppearanceTemplate: m_tileWidthInMeters = chunkWidth / tiles.
  const tw=f(cw/tiles);
  return {cw,tiles,d:f(f(tw*.5)*size)};
}

// ClientChunk::create grows m_boxExtent over the nine fan vertices of every
// tile, i.e. poles originOffset .. originOffset + 2*tiles in both axes.
export function chunkExtent(terrain,x,z,size){
  const h=chunkHeights(terrain,x,z,size), n=terrain.poles, end=ORIGIN_OFFSET+2*terrain.info.tilesPerChunk;
  let lo=Infinity, hi=-Infinity;
  for(let j=ORIGIN_OFFSET;j<=end;j++)for(let i=ORIGIN_OFFSET;i<=end;i++){
    const y=h[j*n+i];
    if(!Number.isFinite(y))continue;
    if(y<lo)lo=y;
    if(y>hi)hi=y;
  }
  return lo<=hi?[lo,hi]:[0,0];
}

// ---------------------------------------------------------------------
// Level of detail selection

// The steady state native LevelOfDetail::selectActualLevelOfDetail converges
// to when every requested chunk is available.
//   position: reference object position [x,y,z]. In the default free chase
//     view this is the player (GroundScene sets the terrain reference object
//     to the player and TerrainQuadTree::setUseDistance2d(true)); in other
//     views it is the camera with 3D distances.
//   farPlane: camera far plane (only used when farTerrainRadius is set).
//   config: lodConfig() result.
//   distance2d: TerrainQuadTree ms_useDistance2d (default true, free chase).
//   extent(x,z,size) -> [minY,maxY]: chunk box extent; defaults to the
//     generated chunk (chunkExtent). Only needed for 3D distance or height
//     bias; the node box extent is the union of every chunk added under it.
// Returns [{x, z, size, larger:[n,e,s,w]}] in leaf chunk units.
export function selectChunks(terrain,position,{farPlane,config=lodConfig(),distance2d=true,extent}={}){
  if(!terrain?.info||!position||typeof position.length!=='number'||position.length<3)throw Error('Invalid LOD query');
  const cw=f(terrain.info.chunkWidth);
  if(!(cw>0&&Number.isFinite(cw)&&terrain.info.mapWidth>0&&Number.isFinite(terrain.info.mapWidth)))throw Error('Invalid terrain dimensions');
  const top=Math.trunc(f(terrain.info.mapWidth)/cw);
  if(!(Number.isSafeInteger(top)&&top>=2&&top<=65536&&Math.log2(top)%1===0))throw Error('Invalid terrain quadtree size');
  const hbi=Math.trunc(f(config.heightBiasFactor*cw));
  const needY=!distance2d||(config.useHeightBias&&Number.isFinite(hbi)&&hbi!==0);
  const ext=extent??((x,z,s)=>chunkExtent(terrain,x,z,s));
  if(!needY)return run(top,cw,position,farPlane,config,distance2d,null).list;
  // Node extents only grow as chunks are added (TerrainQuadTree::Node::addChunk),
  // so iterate to the fixed point of a fresh load at this position.
  const chunks=new Map(), nodeY=new Map();
  let result;
  for(let pass=0;pass<64;pass++){
    result=run(top,cw,position,farPlane,config,distance2d,nodeY);
    let grew=false;
    for(const k of result.visited){
      if(chunks.has(k))continue;
      const [s,x,z]=k.split(',').map(Number);
      const raw=ext(x,z,s);
      const lo=Number.isFinite(raw?.[0])?raw[0]:0, hi=Number.isFinite(raw?.[1])?raw[1]:0;
      const e=lo<=hi?[lo,hi]:[hi,lo];
      chunks.set(k,e);
      grew=true;
      // Every ancestor's extent grows to include this chunk.
      for(let size=s,nx=x,nz=z;size<=top;size*=2){
        const ax=Math.floor((nx+top/2)/size)*size-top/2, az=Math.floor((nz+top/2)/size)*size-top/2;
        const key=`${size},${ax},${az}`, y=nodeY.get(key);
        if(!y)nodeY.set(key,[e[0],e[1]]);
        else{y[0]=Math.min(y[0],e[0]);y[1]=Math.max(y[1],e[1]);}
      }
    }
    if(!grew)return result.list;
  }
  return result.list;
}

function run(top,cw,position,farPlane,config,distance2d,nodeY){
  const [px,py,pz]=[f(position[0]),f(position[1]),f(position[2])];
  if(!Number.isFinite(px)||!Number.isFinite(py)||!Number.isFinite(pz))return {list:[],visited:[]};
  // setThreshold / setForceHighThreshold / setHeightBiasFactor.
  const thresholdProd=f(config.threshold*cw);
  const thresholdInternal=config.threshold>0&&Number.isFinite(config.threshold)&&thresholdProd>0&&Number.isFinite(thresholdProd)?f(1/thresholdProd):Infinity;
  const rawForceHigh=f(f(config.forceHighThreshold*cw)+f(0.012345));
  const forceHighRange=Number.isFinite(rawForceHigh)?Math.max(0,rawForceHigh):0;
  const rawForceHigh2=f(forceHighRange*forceHighRange);
  const forceHighRange2=Number.isFinite(rawForceHigh2)?rawForceHigh2:0;
  const rawHbi=Math.trunc(f(config.heightBiasFactor*cw));
  const heightBiasInternal=Number.isFinite(rawHbi)?rawHbi:0;
  const farDetail=config.farTerrainDetailPercent|0;
  // Build radius: legacy 4096*sqrt(2) unless farTerrainRadius (capped by the
  // camera far plane) is larger.
  const legacy=f(4096*f(Math.sqrt(2)));
  const camFar=f(Number.isFinite(farPlane)?farPlane:config.cameraFarPlane);
  const radiusCfg=f(config.farTerrainRadius);
  const requested=Number.isFinite(camFar)&&Number.isFinite(radiusCfg)?Math.min(camFar,radiusCfg):0;
  const buildR=Math.max(legacy,requested);
  const rawBuildR2=f(buildR*buildR);
  const buildR2=Number.isFinite(rawBuildR2)?rawBuildR2:f(legacy*legacy);

  // TerrainQuadTree::Node::getDistanceSquared.
  const distance2=(x,z,size)=>{
    const x0=f(x*cw), z0=f(z*cw), x1=f(x0+f(size*cw)), z1=f(z0+f(size*cw));
    if(distance2d){
      if(px>=x0&&px<=x1&&pz>=z0&&pz<=z1)return 0;
      const cx=px<x0?x0:px>x1?x1:px, cz=pz<z0?z0:pz>z1?z1:pz;
      const dx=f(px-cx), dz=f(pz-cz);
      return f(f(dx*dx)+f(dz*dz));
    }
    const y=nodeY?.get(`${size},${x},${z}`);
    if(px>=x0&&px<=x1&&pz>=z0&&pz<=z1&&(!y||(y[0]<=py&&y[1]>=py)))return 0;
    // An uninitialised extent has y = 0 (Node constructor) and uses the min.
    const y0=y?f(y[0]):0, y1=y?f(y[1]):0;
    const cz=pz<z0?z0:pz>z1?z1:pz;
    const cy=(py<y0||!y)?y0:py>y1?y1:py;
    const cx=px<x0?x0:px>x1?x1:px;
    const dx=f(px-cx), dy=f(py-cy), dz=f(pz-cz);
    return f(f(f(dx*dx)+f(dy*dy))+f(dz*dz));
  };

  // LevelOfDetail::computeDesiredLevelOfDetail; null when outside range.
  const desired=(x,z,size)=>{
    const d2=distance2(x,z,size);
    if(!(Number.isFinite(d2)&&Number.isFinite(buildR2)&&f(buildR2-d2)>=0))return null;
    const dist=d2<=forceHighRange2?0:Math.max(0,f(f(Math.sqrt(d2))-forceHighRange));
    let bias=0;
    const y=nodeY?.get(`${size},${x},${z}`);
    if(config.useHeightBias&&heightBiasInternal&&y){
      const rawBias=Math.trunc(Math.trunc(f(f(y[1])-f(y[0])))/heightBiasInternal);
      const rawMaxBias=Number.isFinite(config.heightBiasMax)?Math.trunc(size*config.heightBiasMax/100):0;
      const maxBias=Number.isFinite(rawMaxBias)?Math.max(0,rawMaxBias):0;
      bias=Number.isFinite(rawBias)?Math.max(0,Math.min(rawBias,maxBias)):0;
      bias*=size;
    }
    let lod=f(dist*thresholdInternal);
    if(!Number.isFinite(lod))return Infinity;
    if(farDetail&&lod>8)lod=f(lod-Math.min(8,f(f(lod-8)*f(farDetail*f(0.01)))));
    return Math.max(1,Math.trunc(lod)+1-bias);
  };

  const key=(s,x,z)=>`${s},${x},${z}`;
  const half=top/2;
  const inMap=(x,z)=>x>=-half&&z>=-half&&x<half&&z<half;
  const selected=new Set();
  const flags=new Map();
  const list=[], visited=[];
  // A same size neighbour exists only inside the map.
  const neighborSelected=(n,dir)=>{
    const x=n.x+STEP[dir][0]*n.size, z=n.z+STEP[dir][1]*n.size;
    return inMap(x,z)&&selected.has(key(n.size,x,z));
  };
  const childOf=(n,i)=>{
    const h=n.size/2;
    // requestSubNodeChunks / initializeLevelOfDetail child placement.
    return {x:(i===2||i===1)?n.x:n.x+h, z:(i===2||i===3)?n.z:n.z+h, size:h, child:i, parent:n};
  };

  let current=[{x:-half,z:-half,size:top,child:0,parent:null}];
  while(current.length){
    // attemptSplit for every node of this level first.
    for(const n of current){
      visited.push(key(n.size,n.x,n.z));
      if(n.size===1){n.state='selected';selected.add(key(1,n.x,n.z));continue;}
      const want=desired(n.x,n.z,n.size);
      if(want===null)n.state='outside';
      else if(want<n.size)n.state='split';
      else{n.state='selected';selected.add(key(n.size,n.x,n.z));}
    }
    const next=[];
    // processSplitList second loop: neighbour flags and the corner rule.
    for(const n of current){
      if(n.state==='outside')continue;
      if(n.state==='split'){
        const larger=[0,1,2,3].map(d=>neighborSelected(n,d));
        for(let i=0;i<4;i++){
          const c=childOf(n,i), [o0,o1]=OUTER[i];
          if(larger[o0]||larger[o1]){
            // Cannot descend: render the child, stitched to the larger side(s).
            visited.push(key(c.size,c.x,c.z));
            const fl=(larger[o0]?1<<o0:0)|(larger[o1]?1<<o1:0);
            selected.add(key(c.size,c.x,c.z));
            flags.set(key(c.size,c.x,c.z),fl);
            list.push(c);
          }else next.push(c);
        }
      }else{
        // Crack fixup for unsplit nodes: the parent's outer neighbours.
        let fl=0;
        if(n.parent)for(const outer of OUTER[n.child])
          if(neighborSelected(n.parent,outer))fl|=1<<outer;
        flags.set(key(n.size,n.x,n.z),fl);
        list.push(n);
      }
    }
    current=next;
  }
  return {
    list:list.map(n=>({x:n.x,z:n.z,size:n.size,larger:toNesw(flags.get(key(n.size,n.x,n.z))??0)})),
    visited,
  };
}

// ---------------------------------------------------------------------
// Chunk geometry

// constructionIndirectionArray (ClientChunk.cpp): pole offsets of the nine
// fan vertices from the tile's south-west pole.
const FAN=[[1,1],[0,1],[0,2],[1,2],[2,2],[2,1],[2,0],[1,0],[0,0]];
// constructionTileIndexArrays (ShaderSet.cpp), IBP_* order.
const IBP_center=0, IBP_north=1, IBP_northwest=2, IBP_west=3, IBP_southwest=4,
  IBP_south=5, IBP_southeast=6, IBP_east=7, IBP_northeast=8;
export const TILE_PATTERNS=[
  [0,1,2, 0,2,3, 0,3,4, 0,4,5, 0,5,6, 0,6,7, 0,7,8, 0,8,1],
  [0,1,2, 0,2,4, 0,4,5, 0,5,6, 0,6,7, 0,7,8, 0,8,1],
  [0,2,4, 0,4,5, 0,5,6, 0,6,7, 0,7,8, 0,8,2],
  [0,2,3, 0,3,4, 0,4,5, 0,5,6, 0,6,7, 0,7,8, 0,8,2],
  [0,2,3, 0,3,4, 0,4,5, 0,5,6, 0,6,8, 0,8,2],
  [0,1,2, 0,2,3, 0,3,4, 0,4,5, 0,5,6, 0,6,8, 0,8,1],
  [0,1,2, 0,2,3, 0,3,4, 0,4,6, 0,6,8, 0,8,1],
  [0,1,2, 0,2,3, 0,3,4, 0,4,6, 0,6,7, 0,7,8, 0,8,1],
  [0,1,2, 0,2,4, 0,4,6, 0,6,7, 0,7,8, 0,8,1],
];

// ShaderSet.cpp getTilePatternIndex, flags in native N/W/S/E bit order.
export function tilePattern(x,z,topTile,flags){
  if(flags===0||(x!==0&&z!==0&&x!==topTile&&z!==topTile))return IBP_center;
  if(z===0&&(flags&SOUTH_FLAG)){
    if(x===0&&(flags&WEST_FLAG))return IBP_southwest;
    if(x===topTile&&(flags&EAST_FLAG))return IBP_southeast;
    return IBP_south;
  }
  if(x===0&&(flags&WEST_FLAG))
    return z===topTile&&(flags&NORTH_FLAG)?IBP_northwest:IBP_west;
  if(z===topTile&&(flags&NORTH_FLAG))
    return x===topTile&&(flags&EAST_FLAG)?IBP_northeast:IBP_north;
  if(x===topTile&&(flags&EAST_FLAG))return IBP_east;
  return IBP_center;
}

// Geometry of the native ClientChunk at (x, z) of `size` leaf chunks with
// larger neighbours [n,e,s,w]. Native keeps nine vertices per tile primitive;
// they are the shared (2*tiles+1)^2 pole grid here, row-major from the south
// west corner, so positions[3*(j*(2*tiles+1)+i)] is pole (i, j). Indices are
// the native tile index buffers in native order, tile by tile (z rows, then x).
export function chunkMesh(terrain,x,z,size,larger){
  if(!terrain?.info||!Number.isInteger(terrain.info.tilesPerChunk)||terrain.info.tilesPerChunk<1||terrain.info.tilesPerChunk>1024)throw Error('Invalid terrain');
  const {cw,tiles,d}=geometry(terrain,size);
  const h=chunkHeights(terrain,x,z,size), n=terrain.poles, g=2*tiles+1;
  // _generateVertexPositions: x accumulates fx += distanceBetweenPoles from
  // start.x; z = start.z + z * distanceBetweenPoles; y = start.y(0) + height.
  const sx=f(f(x*cw)-f(ORIGIN_OFFSET*d)), sz=f(f(z*cw)-f(ORIGIN_OFFSET*d));
  if(!Number.isFinite(d)||d<=0||!Number.isFinite(sx)||!Number.isFinite(sz))throw Error('Invalid chunk coordinates');
  const xs=new Float32Array(n);
  for(let i=0,fx=sx;i<n;i++,fx=f(fx+d))xs[i]=fx;
  const positions=new Float32Array(g*g*3);
  let minY=Infinity, maxY=-Infinity;
  for(let j=0;j<g;j++){
    const pj=j+ORIGIN_OFFSET, pz=f(sz+f(pj*d));
    for(let i=0;i<g;i++){
      const pi=i+ORIGIN_OFFSET, o=3*(j*g+i), y=h[pj*n+pi];
      positions[o]=xs[pi];positions[o+1]=y;positions[o+2]=pz;
      if(Number.isFinite(y)){
        if(y<minY)minY=y;
        if(y>maxY)maxY=y;
      }
    }
  }
  const flags=fromNesw(larger);
  const out=[], patterns=new Uint8Array(tiles*tiles);
  for(let tz=0;tz<tiles;tz++)for(let tx=0;tx<tiles;tx++){
    const p=tilePattern(tx,tz,tiles-1,flags);
    patterns[tz*tiles+tx]=p;
    const local=FAN.map(([ox,oz])=>(2*tz+oz)*g+2*tx+ox);
    for(const k of TILE_PATTERNS[p])out.push(local[k]);
  }
  if(minY>maxY){minY=0;maxY=0;}
  const indices=g*g>65535?Uint32Array.from(out):Uint16Array.from(out);
  return {positions,indices,x,z,size,tiles,patterns,
    extent:{min:[xs[ORIGIN_OFFSET],minY,f(sz+f(ORIGIN_OFFSET*d))],max:[xs[ORIGIN_OFFSET+2*tiles],maxY,f(sz+f((ORIGIN_OFFSET+2*tiles)*d))]}};
}
