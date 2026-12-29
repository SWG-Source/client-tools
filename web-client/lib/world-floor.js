// Live player movement belongs to the gateway. World-space floors never
// accept a client height, destination, parent ID or synthetic preview data.
export function outsideFloor(terrain, scene, exclusions) {
  const half=terrain?.info?.mapWidth/2;
  if (!Number.isFinite(half) || half<=0 || typeof terrain.height!=='function') return;
  const name=(typeof scene==='string'?scene:'').toLowerCase().replaceAll('\\','/')
    .replace(/^terrain\//,'').replace(/\.trn$/,'');
  const sample=(x,y,z,tolerance)=>{
    if (![x,y,z,tolerance].every(Number.isFinite) || tolerance<0) return;
    if (!(x>=-half && z>=-half && x<half && z<half)) return;
    // A hole has no terrain. A building may still supply its own floor.
    if (exclusions?.excluded?.(x,z) || exclusions?.blocked?.(x,z)) return;
    const h=terrain.height(x,z);
    if (Number.isFinite(h) && Math.abs(h-y)<=tolerance) return h;
  };
  // Keep the sampler off the wire. The viewport receives the pole grids
  // separately via the world action, with the same native chunk layout.
  const triangles=[];
  Object.defineProperty(triangles,'sample',{value:sample});
  return { index:0, name:name||'outdoors', links:[], triangles };
}
export function hasFloor(room) {
  return Boolean(room && Array.isArray(room.triangles) && (room.triangles.length || room.triangles.sample));
}
