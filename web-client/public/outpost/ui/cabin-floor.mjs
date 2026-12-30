// Camera movement in the source mesh's Y-up coordinate system, in metres.
const eyeHeight = 1.55;
const radius = 0.18;
const maxRise = 0.15;

// Project a floor triangle onto XZ. Its barycentric coordinates also give the
// exact elevation on a ramp. Ignore vertical or degenerate faces.
function plane([x, y, z, bx, by, bz, cx, cy, cz]) {
  const ux = bx - x, uz = bz - z, vx = cx - x, vz = cz - z;
  const determinant = ux * vz - uz * vx;
  if (Math.abs(determinant) < 1e-9) return null;
  return (px, pz) => {
    const u = ((px - x) * vz - (pz - z) * vx) / determinant;
    const v = ((pz - z) * ux - (px - x) * uz) / determinant;
    if (u < -1e-6 || v < -1e-6 || u + v > 1.000001) return null;
    return y + u * (by - y) + v * (cy - y);
  };
}

export function cabinObstacles({ boxes, props }) {
  const obstacles = boxes.slice();
  // The optional pilot station and terminal are separate objects outside
  // the portal's collision boxes. Reserve space around their layout anchors.
  if (props) obstacles.push(
    [-0.34, 0.8, 3.55, 0.33, 2.03, 4.22],
    [1.27, 0, -6, 1.75, 2.5, -5.43]
  );
  return obstacles;
}

export function createCabinFloor(info) {
  const surfaces = info.floor.map(plane).filter(Boolean);
  const barriers = cabinObstacles(info).map(([x0, y0, z0, x1, y1, z1]) =>
    (x, y, z) => y < y1 && y + eyeHeight + radius > y0 &&
      x > x0 - radius && x < x1 + radius && z > z0 - radius && z < z1 + radius);

  return function move(eye, dx, dz) {
    let [x, y, z] = eye;
    y -= eyeHeight;
    function slide(px, pz) {
      let ground = null, nearest = maxRise;
      for (const sample of surfaces) {
        const h = sample(px, pz);
        if (h === null || Math.abs(h - y) > nearest) continue;
        ground = h;
        nearest = Math.abs(h - y);
      }
      if (ground === null) return;
      // A seated viewpoint can leave the chair without getting stuck.
      for (const inside of barriers) {
        if (inside(px, ground, pz) && !inside(x, y, z)) return;
      }
      x = px;
      y = ground;
      z = pz;
    }

    // Split long drags into steps smaller than a barrier, then slide along
    // each axis independently. Bound work for a stalled frame or huge delta.
    const steps = Math.ceil(Math.hypot(dx, dz) / (radius / 3));
    if (!Number.isFinite(steps) || !steps) return [...eye];
    for (let i = 0; i < Math.min(steps, 256); ++i) {
      if (dx) slide(x + dx / steps, z);
      if (dz) slide(x, z + dz / steps);
    }
    return [x, y + eyeHeight, z];
  };
}
