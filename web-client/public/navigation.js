// SWG uses Y up and local coordinates inside a building. Resolve height on
// the actual floor triangles, including sloped ramps and overlapping levels.
export function floorAt(triangles, x, y, z, tolerance = 0.4) {
  if (!triangles || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
      !Number.isFinite(tolerance) || tolerance < 0) return;
  if (typeof triangles.sample === 'function') return triangles.sample(x,y,z,tolerance);
  if (!Array.isArray(triangles)) return;
  let best, nearest = tolerance;
  for (const [ax, ay, az, bx, by, bz, cx, cy, cz] of triangles) {
    if (x < Math.min(ax,bx,cx) - 0.001 || x > Math.max(ax,bx,cx) + 0.001 ||
        z < Math.min(az,bz,cz) - 0.001 || z > Math.max(az,bz,cz) + 0.001) continue;
    const det = (bz-cz)*(ax-cx) + (cx-bx)*(az-cz);
    if (Math.abs(det) < 1e-7) continue;
    const a = ((bz-cz)*(x-cx) + (cx-bx)*(z-cz)) / det;
    const b = ((cz-az)*(x-cx) + (ax-cx)*(z-cz)) / det;
    if (a < -0.0001 || b < -0.0001 || a+b > 1.0001) continue;
    const height = ay*a + by*b + cy*(1-a-b);
    if (Math.abs(height - y) <= nearest) { best = height; nearest = Math.abs(height-y); }
  }
  return best;
}

function step(rooms, pose, dx, dz, guard) {
  const [x,y,z] = pose.position;
  const current = rooms[pose.room];
  if (!current) return;
  const near = [current, ...current.links.map(i => rooms[i]).filter(Boolean)];
  const project = (x, z) => {
    for (const r of near) {
      const h = floorAt(r.triangles, x, y, z);
      if (h != null) return { room: r.index, position: [x,h,z] };
    }
  };
  const candidate = project(x+dx, z+dz);
  if (!candidate) return;
  // Leave clearance on the side being approached. Slide along a wall when
  // one axis is blocked instead of allowing the camera to clip through it.
  if (dx && !project(x+dx+Math.sign(dx)*0.22,z+dz)) return;
  if (dz && !project(x+dx,z+dz+Math.sign(dz)*0.22)) return;
  if(guard && !guard.step(pose.position,candidate.position))return;
  return candidate;
}

export function walk(rooms, pose, input, seconds, guard) {
  const { forward, right, yaw } = input;
  if (!Number.isFinite(seconds) || seconds <= 0) return { ...pose, yaw, speed: 0 };
  const length = Math.hypot(forward, right);
  if (!Number.isFinite(length) || !length) return { ...pose, yaw, speed: 0 };
  const speed = input.run ? 3.8 : 1.75;
  const distance = speed * Math.min(0.15, seconds);
  const count = Math.max(1, Math.ceil(distance / 0.085));
  const factor = distance / (length * count);
  const dx = (Math.sin(yaw)*forward + Math.cos(yaw)*right) * factor;
  const dz = (Math.cos(yaw)*forward - Math.sin(yaw)*right) * factor;
  let result = pose;
  for (let i = 0; i < count; i++) {
    const next = step(rooms, result, dx, dz, guard) || (dx && step(rooms, result, dx, 0, guard)) || (dz && step(rooms, result, 0, dz, guard));
    if (!next) break;
    result = next;
  }
  return { ...result, yaw, speed: result !== pose ? speed : 0, blocked: result === pose };
}
