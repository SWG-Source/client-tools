/**
 * frustum_hiz_cull.mjs
 *
 * Concrete 64-bit (float64 / BigInt64) WebGL2 geometry & culling helper prototype.
 * Zero external dependencies; CPU/ESM runnable under Node.js and browsers.
 *
 * Designed for SWG WASM64 / WebGL2:
 * - WebGL2 GLSL ES 3.00 clip space: column-major matrices, NDC Z in [-1, 1].
 * - Float64 world/clip math avoids precision loss across ±8192m SWG zones.
 * - Conservative odd/NPOT Hi-Z mip pyramid (fragment-pass compatible in WebGL2).
 * - Exact 64-bit unsigned BigInt draw-batch sort keys (no 53-bit truncation).
 */

export const CULL_OUTSIDE = 0;
export const CULL_INTERSECT = 1;
export const CULL_INSIDE = 2;

export const RENDER_PASS = Object.freeze({
  DEPTH_PREPASS: 0,
  SHADOW: 1,
  OPAQUE: 2,
  ALPHA_TEST: 3,
  SKY_WATER: 4,
  TRANSPARENT: 5,
  OVERLAY: 6,
  CUSTOM: 7,
});

export const BLEND_MODE = Object.freeze({
  OPAQUE: 0,
  ALPHA_CUTOUT: 1,
  ALPHA_BLEND: 2,
  ADDITIVE: 3,
});

export const PLANE_LEFT = 0;
export const PLANE_RIGHT = 1;
export const PLANE_BOTTOM = 2;
export const PLANE_TOP = 3;
export const PLANE_NEAR = 4;
export const PLANE_FAR = 5;

export const PLANE_NAMES = Object.freeze([
  'left',
  'right',
  'bottom',
  'top',
  'near',
  'far',
]);

const DEFAULT_PLANE_EPSILON = 1e-5;
const DEFAULT_HIZ_DEPTH_BIAS = 1e-5;
const DEFAULT_NEAR_W_EPS = 1e-5;
const MAX_HIZ_DIMENSION = 16384;
const MAX_HIZ_PIXELS = 67_108_864;
const MAX_BATCH_LEN = 1_048_576;

function ownProp(obj, key, fallback) {
  if (obj === null || typeof obj !== 'object') return fallback;
  if (!Object.hasOwn(obj, key)) return fallback;
  const val = obj[key];
  return val !== undefined ? val : fallback;
}

function safeStr(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'symbol') return value.toString();
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    return String(value);
  } catch {
    try {
      return Object.prototype.toString.call(value);
    } catch {
      return '[unprintable]';
    }
  }
}

// ---------------------------------------------------------------------------
// Minimal column-major Float64 matrix utilities (WebGL2 / GLSL ES 3.00)
// ---------------------------------------------------------------------------

export function mat4Create() {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

export function mat4Multiply(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  for (let col = 0; col < 4; col++) {
    const o = col * 4;
    const b0 = b[o], b1 = b[o + 1], b2 = b[o + 2], b3 = b[o + 3];
    out[o]     = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
    out[o + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
    out[o + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
    out[o + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
  }
  return out;
}

/**
 * Standard WebGL2 / OpenGL perspective projection matrix (NDC Z in [-1, 1]).
 */
export function mat4PerspectiveGL(out, fovYRadians, aspect, near, far) {
  const f = 1.0 / Math.tan(fovYRadians * 0.5);
  const nf = 1.0 / (near - far);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1.0;
  out[14] = 2.0 * far * near * nf;
  return out;
}

/**
 * Standard WebGL2 / OpenGL orthographic projection matrix (NDC Z in [-1, 1]).
 */
export function mat4OrthoGL(out, left, right, bottom, top, near, far) {
  const rl = 1.0 / (right - left);
  const tb = 1.0 / (top - bottom);
  const fn = 1.0 / (far - near);
  out.fill(0);
  out[0] = 2.0 * rl;
  out[5] = 2.0 * tb;
  out[10] = -2.0 * fn;
  out[12] = -(right + left) * rl;
  out[13] = -(top + bottom) * tb;
  out[14] = -(far + near) * fn;
  out[15] = 1.0;
  return out;
}

/**
 * Right-handed lookAt view matrix.
 */
export function mat4LookAtRH(out, eye, target, up) {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz);
  if (!Number.isFinite(len) || len === 0) {
    zx = 0; zy = 0; zz = 1;
  } else {
    zx /= len; zy /= len; zz /= len;
  }

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz);
  if (!Number.isFinite(len) || len === 0) {
    // Fallback up axis orthogonal to view direction when `up` is zero, non-finite, or colinear.
    const fx = Math.abs(zy) < 0.9 ? 0 : 1;
    const fy = Math.abs(zy) < 0.9 ? 1 : 0;
    const fz = 0;
    xx = fy * zz - fz * zy;
    xy = fz * zx - fx * zz;
    xz = fx * zy - fy * zx;
    len = Math.hypot(xx, xy, xz);
  }
  if (!Number.isFinite(len) || len === 0) {
    xx = 1; xy = 0; xz = 0;
  } else {
    xx /= len; xy /= len; xz /= len;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx; out[4] = xy; out[8]  = xz; out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[1] = yx; out[5] = yy; out[9]  = yz; out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[2] = zx; out[6] = zy; out[10] = zz; out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[3] = 0;  out[7] = 0;  out[11] = 0;  out[15] = 1;
  return out;
}

/**
 * General 4x4 matrix inversion (float64). Returns null if singular.
 */
export function mat4Invert(out, m) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  det = 1.0 / det;

  const r0  = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  const r1  = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  const r2  = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  const r3  = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  const r4  = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  const r5  = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  const r6  = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  const r7  = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  const r8  = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  const r9  = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  const r10 = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  const r11 = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  const r12 = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  const r13 = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  const r14 = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  const r15 = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  if (
    !Number.isFinite(r0)  || !Number.isFinite(r1)  || !Number.isFinite(r2)  || !Number.isFinite(r3)  ||
    !Number.isFinite(r4)  || !Number.isFinite(r5)  || !Number.isFinite(r6)  || !Number.isFinite(r7)  ||
    !Number.isFinite(r8)  || !Number.isFinite(r9)  || !Number.isFinite(r10) || !Number.isFinite(r11) ||
    !Number.isFinite(r12) || !Number.isFinite(r13) || !Number.isFinite(r14) || !Number.isFinite(r15)
  ) {
    return null;
  }
  out[0]  = r0;  out[1]  = r1;  out[2]  = r2;  out[3]  = r3;
  out[4]  = r4;  out[5]  = r5;  out[6]  = r6;  out[7]  = r7;
  out[8]  = r8;  out[9]  = r9;  out[10] = r10; out[11] = r11;
  out[12] = r12; out[13] = r13; out[14] = r14; out[15] = r15;
  return out;
}

export function transformPoint4(out, m, x, y, z, w = 1.0) {
  out[0] = m[0] * x + m[4] * y + m[8]  * z + m[12] * w;
  out[1] = m[1] * x + m[5] * y + m[9]  * z + m[13] * w;
  out[2] = m[2] * x + m[6] * y + m[10] * z + m[14] * w;
  out[3] = m[3] * x + m[7] * y + m[11] * z + m[15] * w;
  return out;
}

/**
 * Extracts the 8 world-space corners of a WebGL2 [-1, 1] NDC frustum given invViewProj.
 * Ordering: 4 near corners (z=-1) then 4 far corners (z=+1), each (BL, BR, TR, TL).
 */
const NDC_CORNERS = Object.freeze([
  -1, -1, -1,  1, -1, -1,  1, 1, -1, -1, 1, -1,
  -1, -1,  1,  1, -1,  1,  1, 1,  1, -1, 1,  1,
]);

export function extractFrustumCorners(invViewProj) {
  const m0 = invViewProj[0],  m1 = invViewProj[1],  m2 = invViewProj[2],  m3 = invViewProj[3];
  const m4 = invViewProj[4],  m5 = invViewProj[5],  m6 = invViewProj[6],  m7 = invViewProj[7];
  const m8 = invViewProj[8],  m9 = invViewProj[9],  m10 = invViewProj[10], m11 = invViewProj[11];
  const m12 = invViewProj[12], m13 = invViewProj[13], m14 = invViewProj[14], m15 = invViewProj[15];
  const corners = new Array(8);
  for (let i = 0; i < 8; i++) {
    const k = i * 3;
    const x = NDC_CORNERS[k];
    const y = NDC_CORNERS[k + 1];
    const z = NDC_CORNERS[k + 2];
    const tx = m0 * x + m4 * y + m8 * z + m12;
    const ty = m1 * x + m5 * y + m9 * z + m13;
    const tz = m2 * x + m6 * y + m10 * z + m14;
    const w = m3 * x + m7 * y + m11 * z + m15;
    if (!Number.isFinite(w) || w === 0) {
      corners[i] = [0, 0, 0];
      continue;
    }
    const invW = 1.0 / w;
    if (!Number.isFinite(invW)) {
      corners[i] = [0, 0, 0];
      continue;
    }
    const cx = tx * invW;
    const cy = ty * invW;
    const cz = tz * invW;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) {
      corners[i] = [0, 0, 0];
      continue;
    }
    corners[i] = [cx, cy, cz];
  }
  return corners;
}

// ---------------------------------------------------------------------------
// 1. Gribb-Hartmann 6-Plane Frustum Extraction (WebGL2 NDC [-1, 1])
// ---------------------------------------------------------------------------

/**
 * Extracts 6 normalized inward-pointing frustum planes from a column-major
 * view-projection matrix using the Gribb-Hartmann method.
 *
 * For WebGL2 NDC Z in [-1, 1] (GLSL ES 3.00):
 *   left   = row3 + row0
 *   right  = row3 - row0
 *   bottom = row3 + row1
 *   top    = row3 - row1
 *   near   = row3 + row2   (NOT row2, which is D3D9 [0, 1]!)
 *   far    = row3 - row2
 *
 * Plane layout: Float64Array(24), stride 4 = (nx, ny, nz, d) per plane.
 * Inside condition: nx*x + ny*y + nz*z + d >= 0.
 *
 * @param {ArrayLike<number>} viewProj Column-major 4x4 matrix (16 elements).
 * @param {Object} [options]
 * @param {'gl'|'d3d'} [options.ndcDepthMode='gl'] 'gl' for WebGL2 [-1,1], 'd3d' for [0,1].
 * @param {Float64Array} [options.out] Optional pre-allocated Float64Array(24).
 * @returns {Float64Array} Packed 6 planes (24 float64s).
 */
function writeFrustumPlane(out, idx, a, b, c, d) {
  const o = idx * 4;
  const len = Math.hypot(a, b, c);
  const inv = len > 0 ? 1.0 / len : Infinity;
  const nx = a * inv;
  const ny = b * inv;
  const nz = c * inv;
  const nd = d * inv;
  if (
    inv > 0 && Number.isFinite(inv) &&
    Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz) &&
    Number.isFinite(nd)
  ) {
    out[o] = nx;
    out[o + 1] = ny;
    out[o + 2] = nz;
    out[o + 3] = nd;
  } else {
    // Degenerate plane (e.g., infinite far plane, subnormal 1/len, or d*inv overflow):
    // keep distance sign safely inside.
    out[o] = 0;
    out[o + 1] = 0;
    out[o + 2] = 0;
    out[o + 3] = d < 0 ? -1e30 : 1e30;
  }
}

export function extractFrustumPlanes(viewProj, options = {}) {
  const opts = options ?? {};
  const ndcDepthMode = ownProp(opts, 'ndcDepthMode', 'gl');
  const rawOut = ownProp(opts, 'out', undefined);
  const out = rawOut !== undefined ? rawOut : new Float64Array(24);
  if (!viewProj || viewProj.length < 16) {
    throw new TypeError('viewProj must be an array-like of at least 16 numbers');
  }
  if (ndcDepthMode !== 'gl' && ndcDepthMode !== 'd3d') {
    throw new RangeError(`Unsupported ndcDepthMode: ${safeStr(ndcDepthMode)}`);
  }

  // Row vectors of column-major matrix M (row r = [m[r], m[r+4], m[r+8], m[r+12]]).
  const r00 = viewProj[0], r01 = viewProj[4], r02 = viewProj[8],  r03 = viewProj[12];
  const r10 = viewProj[1], r11 = viewProj[5], r12 = viewProj[9],  r13 = viewProj[13];
  const r20 = viewProj[2], r21 = viewProj[6], r22 = viewProj[10], r23 = viewProj[14];
  const r30 = viewProj[3], r31 = viewProj[7], r32 = viewProj[11], r33 = viewProj[15];

  writeFrustumPlane(out, PLANE_LEFT,   r30 + r00, r31 + r01, r32 + r02, r33 + r03);
  writeFrustumPlane(out, PLANE_RIGHT,  r30 - r00, r31 - r01, r32 - r02, r33 - r03);
  writeFrustumPlane(out, PLANE_BOTTOM, r30 + r10, r31 + r11, r32 + r12, r33 + r13);
  writeFrustumPlane(out, PLANE_TOP,    r30 - r10, r31 - r11, r32 - r12, r33 - r13);

  if (ndcDepthMode === 'gl') {
    // WebGL2 / OpenGL NDC z in [-1, 1] => c_w + c_z >= 0
    writeFrustumPlane(out, PLANE_NEAR, r30 + r20, r31 + r21, r32 + r22, r33 + r23);
  } else {
    // D3D9 / Vulkan NDC z in [0, 1] => c_z >= 0 (provided only for mismatch tests)
    writeFrustumPlane(out, PLANE_NEAR, r20, r21, r22, r23);
  }
  writeFrustumPlane(out, PLANE_FAR, r30 - r20, r31 - r21, r32 - r22, r33 - r23);

  return out;
}

/**
 * Signed distance from a 3D point to plane `planeIndex` (positive = inside frustum).
 */
export function planeSignedDistance(planes, planeIndex, x, y, z) {
  const o = planeIndex * 4;
  return planes[o] * x + planes[o + 1] * y + planes[o + 2] * z + planes[o + 3];
}

// ---------------------------------------------------------------------------
// 2. Sphere & AABB Frustum Culling (Conservative / Zero False Negatives)
// ---------------------------------------------------------------------------

/**
 * Tests a world-space bounding sphere against 6 inward-pointing frustum planes.
 * Returns CULL_OUTSIDE (0), CULL_INTERSECT (1), or CULL_INSIDE (2).
 */
export function testSphereFrustum(planes, cx, cy, cz, radius, epsilon = DEFAULT_PLANE_EPSILON) {
  const radiusFinite = Number.isFinite(radius);
  if (radius < 0) radius = 0;
  const eps = typeof epsilon === 'number' && !Number.isNaN(epsilon) && epsilon > 0 ? epsilon : 0;
  let allInside = radiusFinite;
  for (let i = 0; i < 6; i++) {
    const o = i * 4;
    const nx = planes[o];
    const ny = planes[o + 1];
    const nz = planes[o + 2];
    const d = planes[o + 3];
    const dist = nx * cx + ny * cy + nz * cz + d;
    const tol = eps > 0 ? eps * (1.0 + Math.abs(d)) : 0;
    if (!Number.isFinite(dist)) {
      allInside = false;
    }
    if (dist < -radius - tol) {
      return CULL_OUTSIDE;
    }
    if (dist < radius + tol) {
      allInside = false;
    }
  }
  return allInside ? CULL_INSIDE : CULL_INTERSECT;
}

/**
 * Tests a world-space AABB [minX,minY,minZ]..[maxX,maxY,maxZ] against 6 frustum planes
 * using the positive-vertex / negative-vertex (p-vertex / n-vertex) method.
 * Returns CULL_OUTSIDE (0), CULL_INTERSECT (1), or CULL_INSIDE (2).
 */
export function testAabbFrustum(
  planes,
  minX, minY, minZ,
  maxX, maxY, maxZ,
  epsilon = DEFAULT_PLANE_EPSILON,
) {
  const eps = typeof epsilon === 'number' && !Number.isNaN(epsilon) && epsilon > 0 ? epsilon : 0;
  let allInside = true;
  for (let i = 0; i < 6; i++) {
    const o = i * 4;
    const nx = planes[o];
    const ny = planes[o + 1];
    const nz = planes[o + 2];
    const d = planes[o + 3];

    // p-vertex: corner furthest along inward normal
    const px = nx >= 0 ? maxX : minX;
    const py = ny >= 0 ? maxY : minY;
    const pz = nz >= 0 ? maxZ : minZ;
    const tol = eps > 0 ? eps * (1.0 + Math.abs(d)) : 0;
    const pDist = nx * px + ny * py + nz * pz + d;
    if (!Number.isFinite(pDist)) {
      allInside = false;
    }
    if (pDist < -tol) {
      return CULL_OUTSIDE;
    }

    // n-vertex: corner furthest opposite inward normal
    // Require strict positive margin (+tol) for CULL_INSIDE soundness.
    const qx = nx >= 0 ? minX : maxX;
    const qy = ny >= 0 ? minY : maxY;
    const qz = nz >= 0 ? minZ : maxZ;
    const qDist = nx * qx + ny * qy + nz * qz + d;
    if (!Number.isFinite(qDist) || qDist < tol) {
      allInside = false;
    }
  }
  return allInside ? CULL_INSIDE : CULL_INTERSECT;
}

/**
 * Point-in-frustum helper (strictly inside with optional tolerance).
 */
export function testPointFrustum(planes, x, y, z, epsilon = 0) {
  const eps = typeof epsilon === 'number' && !Number.isNaN(epsilon) && epsilon > 0 ? epsilon : 0;
  for (let i = 0; i < 6; i++) {
    const o = i * 4;
    if (planes[o] * x + planes[o + 1] * y + planes[o + 2] * z + planes[o + 3] < -eps) {
      return false;
    }
  }
  return true;
}

function testSphereFrustumPreTol(planes, tols, cx, cy, cz, radius) {
  const radiusFinite = Number.isFinite(radius);
  if (radius < 0) radius = 0;
  let allInside = radiusFinite;
  for (let i = 0; i < 6; i++) {
    const o = i * 4;
    const dist = planes[o] * cx + planes[o + 1] * cy + planes[o + 2] * cz + planes[o + 3];
    const tol = tols[i];
    if (!Number.isFinite(dist)) {
      allInside = false;
    }
    if (dist < -radius - tol) {
      return CULL_OUTSIDE;
    }
    if (dist < radius + tol) {
      allInside = false;
    }
  }
  return allInside ? CULL_INSIDE : CULL_INTERSECT;
}

function testAabbFrustumPreTol(planes, tols, minX, minY, minZ, maxX, maxY, maxZ) {
  let allInside = true;
  for (let i = 0; i < 6; i++) {
    const o = i * 4;
    const nx = planes[o];
    const ny = planes[o + 1];
    const nz = planes[o + 2];
    const d = planes[o + 3];
    const tol = tols[i];
    const px = nx >= 0 ? maxX : minX;
    const py = ny >= 0 ? maxY : minY;
    const pz = nz >= 0 ? maxZ : minZ;
    const pDist = nx * px + ny * py + nz * pz + d;
    if (!Number.isFinite(pDist)) {
      allInside = false;
    }
    if (pDist < -tol) {
      return CULL_OUTSIDE;
    }
    const qx = nx >= 0 ? minX : maxX;
    const qy = ny >= 0 ? minY : maxY;
    const qz = nz >= 0 ? minZ : maxZ;
    const qDist = nx * qx + ny * qy + nz * qz + d;
    if (!Number.isFinite(qDist) || qDist < tol) {
      allInside = false;
    }
  }
  return allInside ? CULL_INSIDE : CULL_INTERSECT;
}

// ---------------------------------------------------------------------------
// 3. Conservative Hi-Z Depth Pyramid (WebGL2 Fragment-Pass Compatible)
// ---------------------------------------------------------------------------

/**
 * Builds a conservative Hierarchical-Z (Hi-Z) depth mip pyramid from a base depth buffer.
 *
 * - Standard WebGL2 depth (near=0, far=1): takes MAX over footprint (farthest occluder).
 * - Reversed-Z depth (near=1, far=0): takes MIN over footprint.
 * - NPOT odd dimensions: mip size uses floor(dim / 2) to match WebGL2 texStorage2D,
 *   while the last column/row covers an extra 3rd texel (3x3 conservative rule) so NO
 *   depth sample is ever dropped!
 */
function clampUnit(v, fallback) {
  return typeof v === 'number' && !Number.isNaN(v) ? (v <= 0.0 ? 0.0 : (v >= 1.0 ? 1.0 : v)) : fallback;
}

function reduceHiZBox(sdata, sw, sx0, sxMax, sy0, syMax, rev) {
  if (rev) {
    let acc = Infinity;
    for (let sy = sy0; sy <= syMax; sy++) {
      const rowOffset = sy * sw;
      for (let sx = sx0; sx <= sxMax; sx++) {
        const v = sdata[rowOffset + sx];
        if (Number.isFinite(v) && v < acc) acc = v;
      }
    }
    return acc === Infinity ? 0.0 : acc;
  }
  let acc = -Infinity;
  for (let sy = sy0; sy <= syMax; sy++) {
    const rowOffset = sy * sw;
    for (let sx = sx0; sx <= sxMax; sx++) {
      const v = sdata[rowOffset + sx];
      if (Number.isFinite(v) && v > acc) acc = v;
    }
  }
  return acc === -Infinity ? 1.0 : acc;
}

export class HiZPyramid {
  /**
   * @param {number} width Mip-0 width in texels (>0).
   * @param {number} height Mip-0 height in texels (>0).
   * @param {Float32Array|Float64Array|null} [baseDepth=null] Row-major depth buffer (bottom-left origin).
   * @param {Object} [options]
   * @param {boolean} [options.reversedZ=false]
   * @param {number} [options.maxLevels=16]
   */
  constructor(width, height, baseDepth = null, options = {}) {
    if (
      !Number.isInteger(width) || width <= 0 || width > MAX_HIZ_DIMENSION ||
      !Number.isInteger(height) || height <= 0 || height > MAX_HIZ_DIMENSION ||
      !Number.isSafeInteger(width * height) || width * height > MAX_HIZ_PIXELS
    ) {
      throw new RangeError(`Invalid Hi-Z dimensions: ${safeStr(width)}x${safeStr(height)}`);
    }
    const opts = options ?? {};
    this.reversedZ = Boolean(ownProp(opts, 'reversedZ', false));
    const rawMaxLevels = ownProp(opts, 'maxLevels', undefined);
    this.maxLevels = Number.isInteger(rawMaxLevels) && rawMaxLevels > 0 ? rawMaxLevels : 16;
    this.mips = [];

    const farVal = this.reversedZ ? 0.0 : 1.0;
    const pixelCount = width * height;
    const mip0Data = new Float32Array(pixelCount);
    if (baseDepth) {
      const baseDepthLen = baseDepth.length;
      if (baseDepthLen !== pixelCount) {
        throw new RangeError(`baseDepth length ${safeStr(baseDepthLen)} != ${pixelCount}`);
      }
      mip0Data.set(baseDepth);
    } else {
      mip0Data.fill(farVal);
    }
    this.mips.push({ width, height, data: mip0Data });

    let w = width;
    let h = height;
    while ((w > 1 || h > 1) && this.mips.length < this.maxLevels) {
      const nw = Math.max(1, Math.floor(w / 2));
      const nh = Math.max(1, Math.floor(h / 2));
      this.mips.push({ width: nw, height: nh, data: new Float32Array(nw * nh) });
      w = nw;
      h = nh;
    }

    if (baseDepth) {
      this.rebuild();
    } else {
      for (let l = 1; l < this.mips.length; l++) {
        this.mips[l].data.fill(farVal);
      }
    }
  }

  get width() {
    return this.mips[0].width;
  }

  get height() {
    return this.mips[0].height;
  }

  get levelCount() {
    return this.mips.length;
  }

  /**
   * Recomputes all mip levels >= 1 conservatively from mip 0.
   */
  rebuild() {
    const rev = this.reversedZ;
    const mipCount = this.mips.length;
    for (let level = 1; level < mipCount; level++) {
      const src = this.mips[level - 1];
      const dst = this.mips[level];
      const sw = src.width;
      const sh = src.height;
      const sdata = src.data;
      const dw = dst.width;
      const dh = dst.height;
      const ddata = dst.data;

      const oddW = (sw & 1) === 1;
      const oddH = (sh & 1) === 1;
      const evenW = oddW ? dw - 1 : dw;
      const evenH = oddH ? dh - 1 : dh;

      if (rev) {
        for (let dy = 0; dy < evenH; dy++) {
          const row0 = (dy << 1) * sw;
          const row1 = row0 + sw;
          const dstRow = dy * dw;
          for (let dx = 0; dx < evenW; dx++) {
            const sx0 = dx << 1;
            const v0 = sdata[row0 + sx0];
            const v1 = sdata[row0 + sx0 + 1];
            const v2 = sdata[row1 + sx0];
            const v3 = sdata[row1 + sx0 + 1];
            if (Number.isFinite(v0 + v1 + v2 + v3)) {
              let m = v0 < v1 ? v0 : v1;
              if (v2 < m) m = v2;
              if (v3 < m) m = v3;
              ddata[dstRow + dx] = m;
            } else {
              let acc = Infinity;
              if (Number.isFinite(v0) && v0 < acc) acc = v0;
              if (Number.isFinite(v1) && v1 < acc) acc = v1;
              if (Number.isFinite(v2) && v2 < acc) acc = v2;
              if (Number.isFinite(v3) && v3 < acc) acc = v3;
              ddata[dstRow + dx] = acc === Infinity ? 0.0 : acc;
            }
          }
        }
      } else {
        for (let dy = 0; dy < evenH; dy++) {
          const row0 = (dy << 1) * sw;
          const row1 = row0 + sw;
          const dstRow = dy * dw;
          for (let dx = 0; dx < evenW; dx++) {
            const sx0 = dx << 1;
            const v0 = sdata[row0 + sx0];
            const v1 = sdata[row0 + sx0 + 1];
            const v2 = sdata[row1 + sx0];
            const v3 = sdata[row1 + sx0 + 1];
            if (Number.isFinite(v0 + v1 + v2 + v3)) {
              let m = v0 > v1 ? v0 : v1;
              if (v2 > m) m = v2;
              if (v3 > m) m = v3;
              ddata[dstRow + dx] = m;
            } else {
              let acc = -Infinity;
              if (Number.isFinite(v0) && v0 > acc) acc = v0;
              if (Number.isFinite(v1) && v1 > acc) acc = v1;
              if (Number.isFinite(v2) && v2 > acc) acc = v2;
              if (Number.isFinite(v3) && v3 > acc) acc = v3;
              ddata[dstRow + dx] = acc === -Infinity ? 1.0 : acc;
            }
          }
        }
      }

      if (oddW) {
        const dx = dw - 1;
        const sx0 = dx << 1;
        const sxMax = sw - 1;
        for (let dy = 0; dy < evenH; dy++) {
          const sy0 = dy << 1;
          const syMax = Math.min(sh - 1, sy0 + 1);
          ddata[dy * dw + dx] = reduceHiZBox(sdata, sw, sx0, sxMax, sy0, syMax, rev);
        }
      }

      if (oddH) {
        const dy = dh - 1;
        const sy0 = dy << 1;
        const syMax = sh - 1;
        const dstRow = dy * dw;
        for (let dx = 0; dx < dw; dx++) {
          const sx0 = dx << 1;
          const sxMax = oddW && dx === dw - 1 ? sw - 1 : Math.min(sw - 1, sx0 + 1);
          ddata[dstRow + dx] = reduceHiZBox(sdata, sw, sx0, sxMax, sy0, syMax, rev);
        }
      }
    }
  }

  /**
   * Returns the conservative occluder depth across UV rect [minU, maxU] x [minV, maxV]
   * using the selected mip level (sampling all texels touched by the rect for NPOT safety).
   */
  queryMaxDepth(minU, minV, maxU, maxV, levelOverride = -1) {
    let cMinU = clampUnit(minU, 0.0);
    let cMaxU = clampUnit(maxU, 1.0);
    let cMinV = clampUnit(minV, 0.0);
    let cMaxV = clampUnit(maxV, 1.0);
    if (cMinU > cMaxU) { const t = cMinU; cMinU = cMaxU; cMaxU = t; }
    if (cMinV > cMaxV) { const t = cMinV; cMinV = cMaxV; cMaxV = t; }

    const baseW = this.mips[0].width;
    const baseH = this.mips[0].height;
    const maxLv = this.mips.length - 1;
    let level = typeof levelOverride === 'number' && Number.isFinite(levelOverride) ? Math.trunc(levelOverride) : -1;
    if (level < 0) {
      const spanU = (cMaxU - cMinU) * baseW;
      const spanV = (cMaxV - cMinV) * baseH;
      const spanPx = spanU > spanV ? spanU : spanV;
      level = spanPx <= 1.0 ? 0 : Math.min(maxLv, Math.ceil(Math.log2(spanPx)));
    } else {
      level = level <= 0 ? 0 : (level >= maxLv ? maxLv : level);
    }
    level = Number.isFinite(level) ? level : 0;

    const mip = this.mips[level];
    const w = mip.width;
    const h = mip.height;
    const data = mip.data;

    let mip0X0 = Math.floor(cMinU * baseW);
    if (mip0X0 < 0) mip0X0 = 0; else if (mip0X0 >= baseW) mip0X0 = baseW - 1;
    let mip0X1 = Math.floor(cMaxU * baseW);
    if (mip0X1 < 0) mip0X1 = 0; else if (mip0X1 >= baseW) mip0X1 = baseW - 1;
    let mip0Y0 = Math.floor(cMinV * baseH);
    if (mip0Y0 < 0) mip0Y0 = 0; else if (mip0Y0 >= baseH) mip0Y0 = baseH - 1;
    let mip0Y1 = Math.floor(cMaxV * baseH);
    if (mip0Y1 < 0) mip0Y1 = 0; else if (mip0Y1 >= baseH) mip0Y1 = baseH - 1;

    // Unsigned shift is exact for non-negative mip-0 coordinates <= MAX_HIZ_DIMENSION
    // and clamps to mip bounds so NPOT odd border texels are ALWAYS covered conservatively.
    const shiftSafe = level < 31;
    const x0 = Math.min(w - 1, shiftSafe ? (mip0X0 >>> level) : 0);
    const x1 = Math.min(w - 1, shiftSafe ? (mip0X1 >>> level) : 0);
    const y0 = Math.min(h - 1, shiftSafe ? (mip0Y0 >>> level) : 0);
    const y1 = Math.min(h - 1, shiftSafe ? (mip0Y1 >>> level) : 0);

    const rev = this.reversedZ;
    const samples = (y1 - y0 + 1) * (x1 - x0 + 1);
    let depth;
    if (rev) {
      let acc = Infinity;
      for (let y = y0; y <= y1; y++) {
        const rowOffset = y * w;
        for (let x = x0; x <= x1; x++) {
          const v = data[rowOffset + x];
          if (Number.isFinite(v) && v < acc) acc = v;
        }
      }
      depth = acc === Infinity ? 0.0 : acc;
    } else {
      let acc = -Infinity;
      for (let y = y0; y <= y1; y++) {
        const rowOffset = y * w;
        for (let x = x0; x <= x1; x++) {
          const v = data[rowOffset + x];
          if (Number.isFinite(v) && v > acc) acc = v;
        }
      }
      depth = acc === -Infinity ? 1.0 : acc;
    }
    return { depth, level, samples, x0, x1, y0, y1 };
  }
}

/**
 * Projects a world-space AABB into WebGL2 UV [0,1]^2 and depth [0,1].
 * Returns `behindNear: true` if ANY corner lies at/behind the near plane so the caller
 * stays strictly conservative (never falsely occludes camera-straddling boxes).
 */
function projectAabbCore(
  viewProj,
  minX, minY, minZ,
  maxX, maxY, maxZ,
  nearWEps,
  reversedZ,
  ndcDepthMode,
) {
  const isD3d = ndcDepthMode === 'd3d';
  const nearClipZ = isD3d ? 0.0 : -1.0;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let nearestDepth = reversedZ ? -Infinity : Infinity;
  let farthestDepth = reversedZ ? Infinity : -Infinity;

  const m0 = viewProj[0],  m1 = viewProj[1],  m2 = viewProj[2],  m3 = viewProj[3];
  const m4 = viewProj[4],  m5 = viewProj[5],  m6 = viewProj[6],  m7 = viewProj[7];
  const m8 = viewProj[8],  m9 = viewProj[9],  m10 = viewProj[10], m11 = viewProj[11];
  const m12 = viewProj[12], m13 = viewProj[13], m14 = viewProj[14], m15 = viewProj[15];

  for (let ix = 0; ix < 2; ix++) {
    const x = ix === 0 ? minX : maxX;
    const x0 = m0 * x;
    const x1 = m1 * x;
    const x2 = m2 * x;
    const x3 = m3 * x;
    for (let iy = 0; iy < 2; iy++) {
      const y = iy === 0 ? minY : maxY;
      const xy0 = x0 + m4 * y;
      const xy1 = x1 + m5 * y;
      const xy2 = x2 + m6 * y;
      const xy3 = x3 + m7 * y;
      for (let iz = 0; iz < 2; iz++) {
        const z = iz === 0 ? minZ : maxZ;
        const w = xy3 + m11 * z + m15;
        if (!Number.isFinite(w) || !(w > nearWEps)) {
          return { valid: false, behindNear: true, offscreen: false };
        }
        const invW = 1.0 / w;
        const ndcX = (xy0 + m8 * z + m12) * invW;
        const ndcY = (xy1 + m9 * z + m13) * invW;
        const ndcZ = (xy2 + m10 * z + m14) * invW;
        if (
          !Number.isFinite(invW) ||
          !Number.isFinite(ndcX) ||
          !Number.isFinite(ndcY) ||
          !Number.isFinite(ndcZ)
        ) {
          return { valid: false, behindNear: true, offscreen: false };
        }

        if (reversedZ ? ndcZ > 1.0 : ndcZ < nearClipZ) {
          // Straddles near clip plane (NDC z < -1 GL / < 0 D3D standard, > +1 reversed-Z).
          return { valid: false, behindNear: true, offscreen: false };
        }

        // WebGL2 bottom-left origin UV mapping (no D3D9 Y flip).
        const u = 0.5 * ndcX + 0.5;
        const v = 0.5 * ndcY + 0.5;
        const rawDepth = isD3d ? ndcZ : 0.5 * ndcZ + 0.5;
        const depth = rawDepth <= 0.0 ? 0.0 : (rawDepth >= 1.0 ? 1.0 : rawDepth);

        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        if (reversedZ) {
          if (depth > nearestDepth) nearestDepth = depth;
          if (depth < farthestDepth) farthestDepth = depth;
        } else {
          if (depth < nearestDepth) nearestDepth = depth;
          if (depth > farthestDepth) farthestDepth = depth;
        }
      }
    }
  }

  const offscreen = maxU < 0.0 || minU > 1.0 || maxV < 0.0 || minV > 1.0;
  return {
    valid: !offscreen,
    behindNear: false,
    offscreen,
    minU,
    maxU,
    minV,
    maxV,
    nearestDepth,
    farthestDepth,
  };
}

function queryHiZDepthOnly(hizPyramid, minU, minV, maxU, maxV) {
  const cMinU = minU <= 0.0 ? 0.0 : (minU >= 1.0 ? 1.0 : minU);
  const cMaxU = maxU <= 0.0 ? 0.0 : (maxU >= 1.0 ? 1.0 : maxU);
  const cMinV = minV <= 0.0 ? 0.0 : (minV >= 1.0 ? 1.0 : minV);
  const cMaxV = maxV <= 0.0 ? 0.0 : (maxV >= 1.0 ? 1.0 : maxV);
  const mips = hizPyramid.mips;
  const baseW = mips[0].width;
  const baseH = mips[0].height;
  const maxLv = mips.length - 1;
  const spanU = (cMaxU - cMinU) * baseW;
  const spanV = (cMaxV - cMinV) * baseH;
  const spanPx = spanU > spanV ? spanU : spanV;
  const level = spanPx <= 1.0 ? 0 : Math.min(maxLv, Math.ceil(Math.log2(spanPx)));

  const mip = mips[level];
  const w = mip.width;
  const h = mip.height;
  const data = mip.data;

  let mip0X0 = Math.floor(cMinU * baseW);
  if (mip0X0 < 0) mip0X0 = 0; else if (mip0X0 >= baseW) mip0X0 = baseW - 1;
  let mip0X1 = Math.floor(cMaxU * baseW);
  if (mip0X1 < 0) mip0X1 = 0; else if (mip0X1 >= baseW) mip0X1 = baseW - 1;
  let mip0Y0 = Math.floor(cMinV * baseH);
  if (mip0Y0 < 0) mip0Y0 = 0; else if (mip0Y0 >= baseH) mip0Y0 = baseH - 1;
  let mip0Y1 = Math.floor(cMaxV * baseH);
  if (mip0Y1 < 0) mip0Y1 = 0; else if (mip0Y1 >= baseH) mip0Y1 = baseH - 1;

  const shiftSafe = level < 31;
  const x0 = Math.min(w - 1, shiftSafe ? (mip0X0 >>> level) : 0);
  const x1 = Math.min(w - 1, shiftSafe ? (mip0X1 >>> level) : 0);
  const y0 = Math.min(h - 1, shiftSafe ? (mip0Y0 >>> level) : 0);
  const y1 = Math.min(h - 1, shiftSafe ? (mip0Y1 >>> level) : 0);

  if (hizPyramid.reversedZ) {
    let acc = Infinity;
    for (let y = y0; y <= y1; y++) {
      const rowOffset = y * w;
      for (let x = x0; x <= x1; x++) {
        const v = data[rowOffset + x];
        if (Number.isFinite(v) && v < acc) acc = v;
      }
    }
    return acc === Infinity ? 0.0 : acc;
  }
  let acc = -Infinity;
  for (let y = y0; y <= y1; y++) {
    const rowOffset = y * w;
    for (let x = x0; x <= x1; x++) {
      const v = data[rowOffset + x];
      if (Number.isFinite(v) && v > acc) acc = v;
    }
  }
  return acc === -Infinity ? 1.0 : acc;
}

function isAabbHiZOccluded(
  hizPyramid,
  viewProj,
  minX, minY, minZ,
  maxX, maxY, maxZ,
  bias,
  nearWEps,
  isD3d,
) {
  const reversedZ = hizPyramid.reversedZ;
  const nearClipZ = isD3d ? 0.0 : -1.0;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let nearestDepth = reversedZ ? -Infinity : Infinity;

  const m0 = viewProj[0],  m1 = viewProj[1],  m2 = viewProj[2],  m3 = viewProj[3];
  const m4 = viewProj[4],  m5 = viewProj[5],  m6 = viewProj[6],  m7 = viewProj[7];
  const m8 = viewProj[8],  m9 = viewProj[9],  m10 = viewProj[10], m11 = viewProj[11];
  const m12 = viewProj[12], m13 = viewProj[13], m14 = viewProj[14], m15 = viewProj[15];

  for (let ix = 0; ix < 2; ix++) {
    const x = ix === 0 ? minX : maxX;
    const x0 = m0 * x;
    const x1 = m1 * x;
    const x2 = m2 * x;
    const x3 = m3 * x;
    for (let iy = 0; iy < 2; iy++) {
      const y = iy === 0 ? minY : maxY;
      const xy0 = x0 + m4 * y;
      const xy1 = x1 + m5 * y;
      const xy2 = x2 + m6 * y;
      const xy3 = x3 + m7 * y;
      for (let iz = 0; iz < 2; iz++) {
        const z = iz === 0 ? minZ : maxZ;
        const w = xy3 + m11 * z + m15;
        if (!Number.isFinite(w) || !(w > nearWEps)) return false;
        const invW = 1.0 / w;
        const ndcX = (xy0 + m8 * z + m12) * invW;
        const ndcY = (xy1 + m9 * z + m13) * invW;
        const ndcZ = (xy2 + m10 * z + m14) * invW;
        if (
          !Number.isFinite(invW) ||
          !Number.isFinite(ndcX) ||
          !Number.isFinite(ndcY) ||
          !Number.isFinite(ndcZ)
        ) {
          return false;
        }
        if (reversedZ ? ndcZ > 1.0 : ndcZ < nearClipZ) return false;

        const u = 0.5 * ndcX + 0.5;
        const v = 0.5 * ndcY + 0.5;
        const rawDepth = isD3d ? ndcZ : 0.5 * ndcZ + 0.5;
        const depth = rawDepth <= 0.0 ? 0.0 : (rawDepth >= 1.0 ? 1.0 : rawDepth);

        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        if (reversedZ) {
          if (depth > nearestDepth) nearestDepth = depth;
        } else {
          if (depth < nearestDepth) nearestDepth = depth;
        }
      }
    }
  }

  if (maxU < 0.0 || minU > 1.0 || maxV < 0.0 || minV > 1.0) return false;
  const occluderDepth = queryHiZDepthOnly(hizPyramid, minU, minV, maxU, maxV);
  return reversedZ
    ? nearestDepth < occluderDepth - bias
    : nearestDepth > occluderDepth + bias;
}

export function projectAabbToScreenRect(
  viewProj,
  minX, minY, minZ,
  maxX, maxY, maxZ,
  options = {},
) {
  const opts = options ?? {};
  const nearWEps = ownProp(opts, 'nearWEps', DEFAULT_NEAR_W_EPS);
  const reversedZ = ownProp(opts, 'reversedZ', false);
  const ndcDepthMode = ownProp(opts, 'ndcDepthMode', 'gl');
  if (ndcDepthMode !== 'gl' && ndcDepthMode !== 'd3d') {
    throw new RangeError(`Unsupported ndcDepthMode: ${safeStr(ndcDepthMode)}`);
  }
  return projectAabbCore(
    viewProj, minX, minY, minZ, maxX, maxY, maxZ,
    nearWEps, reversedZ, ndcDepthMode,
  );
}

/**
 * Conservative Hi-Z occlusion test for a world-space AABB.
 * Returns { occluded: boolean, reason: string, rect, query }.
 */
export function testAabbHiZ(
  hizPyramid,
  viewProj,
  minX, minY, minZ,
  maxX, maxY, maxZ,
  options = {},
) {
  const opts = options ?? {};
  const depthBias = ownProp(opts, 'depthBias', DEFAULT_HIZ_DEPTH_BIAS);
  const nearWEps = ownProp(opts, 'nearWEps', DEFAULT_NEAR_W_EPS);
  const ndcDepthMode = ownProp(opts, 'ndcDepthMode', 'gl');
  const bias = Number.isFinite(depthBias) ? Math.max(0.0, depthBias) : DEFAULT_HIZ_DEPTH_BIAS;
  const rev = hizPyramid.reversedZ;
  if (ndcDepthMode !== 'gl' && ndcDepthMode !== 'd3d') {
    throw new RangeError(`Unsupported ndcDepthMode: ${safeStr(ndcDepthMode)}`);
  }
  const rect = projectAabbCore(
    viewProj, minX, minY, minZ, maxX, maxY, maxZ,
    nearWEps, rev, ndcDepthMode,
  );

  if (rect.behindNear) {
    return { occluded: false, reason: 'behind-near', rect, query: null };
  }
  if (rect.offscreen) {
    return { occluded: false, reason: 'offscreen', rect, query: null };
  }

  const query = hizPyramid.queryMaxDepth(rect.minU, rect.minV, rect.maxU, rect.maxV);
  const occluded = rev
    ? rect.nearestDepth < query.depth - bias
    : rect.nearestDepth > query.depth + bias;

  return {
    occluded,
    reason: occluded ? 'hiz-occluded' : 'visible',
    rect,
    query,
  };
}

/**
 * Conservative Hi-Z occlusion test for a bounding sphere via its enclosing world AABB.
 */
export function testSphereHiZ(hizPyramid, viewProj, cx, cy, cz, radius, options = {}) {
  const r = Math.max(0, radius);
  return testAabbHiZ(
    hizPyramid,
    viewProj,
    cx - r, cy - r, cz - r,
    cx + r, cy + r, cz + r,
    options,
  );
}

// ---------------------------------------------------------------------------
// 4. Distance Culling, Screen-Space Pixel-Size Culling & 64-bit Sort Keys
// ---------------------------------------------------------------------------

/**
 * Conservative distance cull for a bounding sphere against maxDistance.
 * Culls only if the NEAREST surface point on the sphere exceeds maxDistance.
 */
export function testDistanceCull(camPos, cx, cy, cz, radius, maxDistance) {
  const dx = cx - camPos[0];
  const dy = cy - camPos[1];
  const dz = cz - camPos[2];
  const distSq = dx * dx + dy * dy + dz * dz;
  const distCenter = (!Number.isFinite(distSq) || (distSq === 0 && (dx !== 0 || dy !== 0 || dz !== 0)))
    ? Math.hypot(dx, dy, dz)
    : Math.sqrt(distSq);
  const nearestDist = Math.max(0.0, distCenter - Math.max(0, radius));
  const culled = Number.isFinite(maxDistance) && maxDistance >= 0 && nearestDist > maxDistance;
  return { culled, distCenter, nearestDist, distSq };
}

/**
 * Estimates screen-space projected pixel diameter of a bounding sphere.
 * For perspective cameras, uses exact tangent apparent radius r / sqrt(d^2 - r^2).
 * Returns Infinity if camera is inside/touching the sphere.
 */
export function estimateSpherePixelDiameter(camPos, cx, cy, cz, radius, projection) {
  if (Number.isNaN(radius)) return Infinity;
  const r = Math.max(0, radius);
  if (r === 0) return 0;
  if (!Number.isFinite(r)) return Infinity;
  if (!Number.isFinite(projection?.viewportHeightPx) || projection.viewportHeightPx <= 0) return Infinity;

  if (projection.isOrtho) {
    const orthoH = projection.orthoHeightWorld;
    if (!Number.isFinite(orthoH) || !(orthoH > 0)) return Infinity;
    return (2.0 * r / orthoH) * projection.viewportHeightPx;
  }

  const dx = cx - camPos[0];
  const dy = cy - camPos[1];
  const dz = cz - camPos[2];
  const distSq = dx * dx + dy * dy + dz * dz;
  const rSq = r * r;
  const margin = Number.isFinite(projection.offAxisMargin) && projection.offAxisMargin >= 1.0
    ? projection.offAxisMargin
    : 1.0;
  if (!Number.isFinite(distSq) || !Number.isFinite(rSq) || (distSq === 0 && (dx !== 0 || dy !== 0 || dz !== 0))) {
    const dist = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(dist) || dist <= r) return Infinity;
    const tanHalfFovY = Math.tan(projection.fovYRadians * 0.5);
    if (!(tanHalfFovY > 0) || !Number.isFinite(tanHalfFovY)) return Infinity;
    const focalPx = (0.5 * projection.viewportHeightPx) / tanHalfFovY;
    const ratio = r / dist;
    return 2.0 * focalPx * (ratio / Math.sqrt(Math.max(0, 1.0 - ratio * ratio))) * margin;
  }
  if (distSq <= rSq) {
    return Infinity;
  }

  const tanHalfFovY = Math.tan(projection.fovYRadians * 0.5);
  if (!(tanHalfFovY > 0) || !Number.isFinite(tanHalfFovY)) {
    return Infinity;
  }
  const focalPx = (0.5 * projection.viewportHeightPx) / tanHalfFovY;
  // Optional conservative corner multiplier (>= 1.0) to protect wide-FOV screen edges.
  return 2.0 * focalPx * (r / Math.sqrt(distSq - rSq)) * margin;
}

/**
 * Small-object screen-space pixel-size cull test.
 */
export function testSmallObjectCull(camPos, cx, cy, cz, radius, projection, minPixelSize) {
  const pixelDiameter = estimateSpherePixelDiameter(camPos, cx, cy, cz, radius, projection);
  const culled = minPixelSize > 0 && pixelDiameter < minPixelSize;
  return { culled, pixelDiameter };
}

/**
 * Quantizes linear view depth into a 24-bit unsigned integer [0, 0xFFFFFF].
 * If invert === true, produces back-to-front ordering (0 = far, 0xFFFFFF = near).
 */
export function quantizeDepth24(distance, near, far, invert = false) {
  if (!Number.isFinite(distance)) {
    const q = distance === Infinity ? 0xFFFFFF : 0;
    return invert ? (0xFFFFFF - q) : q;
  }
  if (!Number.isFinite(near) || !Number.isFinite(far)) {
    return invert ? 0xFFFFFF : 0;
  }
  let span = Math.max(1e-6, far - near);
  let raw;
  if (!Number.isFinite(span)) {
    const halfSpan = Math.max(1e-6, far * 0.5 - near * 0.5);
    raw = (distance * 0.5 - near * 0.5) / halfSpan;
  } else {
    raw = (distance - near) / span;
  }
  const t = Number.isNaN(raw) ? 0.0 : Math.max(0.0, Math.min(1.0, raw));
  const q = Math.round(t * 0xFFFFFF);
  return invert ? (0xFFFFFF - q) : q;
}

const MASK_3_U32  = 0x7;
const MASK_2_U32  = 0x3;
const MASK_16_U32 = 0xFFFF;
const MASK_24_U32 = 0xFFFFFF;
const MASK_32_N   = 0xFFFFFFFFn;

/**
 * Determines whether a render pass / blend mode requires strict back-to-front depth sorting.
 */
export function isTransparentKey(renderPass, blendMode) {
  return (
    blendMode === BLEND_MODE.ALPHA_BLEND ||
    blendMode === BLEND_MODE.ADDITIVE ||
    renderPass === RENDER_PASS.TRANSPARENT ||
    renderPass === RENDER_PASS.OVERLAY
  );
}

/**
 * Builds an exact 64-bit unsigned BigInt GPU-friendly draw-batch sort key.
 *
 * Opaque / depth / shadow / alpha-cutout layout (minimizes state changes, early-Z F2B):
 *   [63..61 pass:3][60..59 blend:2][58..43 shader:16][42..27 material:16][26..24 lod:3][23..0 depthF2B:24]
 *
 * Transparent / additive / overlay layout (strict B2F depth priority):
 *   [63..61 pass:3][60..59 blend:2][58..35 depthB2F:24][34..19 shader:16][18..3 material:16][2..0 lod:3]
 */
function toMaskedU32(value, mask) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0;
    return (value | 0) & mask;
  }
  if (typeof value === 'bigint') {
    return Number(value & BigInt(mask));
  }
  try {
    return Number(BigInt(value) & BigInt(mask));
  } catch {
    return 0;
  }
}

function packSortKey(p, b, s, m, l, d, transparent) {
  let hi;
  let lo;
  if (transparent) {
    hi = ((p << 29) | (b << 27) | (d << 3) | (s >>> 13)) >>> 0;
    lo = (((s & 0x1FFF) << 19) | (m << 3) | l) >>> 0;
  } else {
    hi = ((p << 29) | (b << 27) | (s << 11) | (m >>> 5)) >>> 0;
    lo = (((m & 0x1F) << 27) | (l << 24) | d) >>> 0;
  }
  return (BigInt(hi) << 32n) | BigInt(lo);
}

export function makeSortKey(params = {}) {
  const pObj = params ?? {};
  const p = toMaskedU32(ownProp(pObj, 'renderPass', RENDER_PASS.OPAQUE), MASK_3_U32);
  const b = toMaskedU32(ownProp(pObj, 'blendMode', BLEND_MODE.OPAQUE), MASK_2_U32);
  const s = toMaskedU32(ownProp(pObj, 'shaderId', 0), MASK_16_U32);
  const m = toMaskedU32(ownProp(pObj, 'materialId', 0), MASK_16_U32);
  const l = toMaskedU32(ownProp(pObj, 'lodLevel', 0), MASK_3_U32);
  const d = toMaskedU32(ownProp(pObj, 'depth24', 0), MASK_24_U32);
  return packSortKey(p, b, s, m, l, d, isTransparentKey(p, b));
}

/**
 * Decodes a 64-bit unsigned BigInt sort key back into its component fields.
 */
export function decodeSortKey(key) {
  if (typeof key !== 'bigint') {
    throw new TypeError(`decodeSortKey expected a BigInt sort key, got ${typeof key}`);
  }
  const k = BigInt.asUintN(64, key);
  const hi = Number(k >> 32n);
  const lo = Number(k & MASK_32_N);
  const renderPass = (hi >>> 29) & MASK_3_U32;
  const blendMode = (hi >>> 27) & MASK_2_U32;
  const transparent = isTransparentKey(renderPass, blendMode);

  if (transparent) {
    return {
      renderPass,
      blendMode,
      transparent: true,
      depth24: (hi >>> 3) & MASK_24_U32,
      shaderId: ((hi & 0x7) << 13) | (lo >>> 19),
      materialId: (lo >>> 3) & MASK_16_U32,
      lodLevel: lo & MASK_3_U32,
    };
  }
  return {
    renderPass,
    blendMode,
    transparent: false,
    shaderId: (hi >>> 11) & MASK_16_U32,
    materialId: ((hi & 0x7FF) << 5) | (lo >>> 27),
    lodLevel: (lo >>> 24) & MASK_3_U32,
    depth24: lo & MASK_24_U32,
  };
}

function compareSortKey(a, b) {
  return a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0;
}

/**
 * Sorts draw batch entries ascending by exact 64-bit BigInt `sortKey`.
 */
export function sortDrawBatches(batches) {
  return batches.sort(compareSortKey);
}

/**
 * Packs draw batch sort keys into a BigUint64Array suitable for WASM64 i64 exchange.
 */
export function packSortKeysBigUint64(batches) {
  if (!Array.isArray(batches)) {
    throw new TypeError('packSortKeysBigUint64 expected an array of batches');
  }
  const len = batches.length;
  if (len > MAX_BATCH_LEN) {
    throw new RangeError(`packSortKeysBigUint64 batch length ${len} exceeds maximum ${MAX_BATCH_LEN}`);
  }
  const out = new BigUint64Array(len);
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(batches, i)) {
      throw new TypeError(`packSortKeysBigUint64 expected BigInt sortKey at index ${i}, got undefined`);
    }
    const key = batches[i]?.sortKey;
    if (typeof key !== 'bigint') {
      throw new TypeError(`packSortKeysBigUint64 expected BigInt sortKey at index ${i}, got ${typeof key}`);
    }
    out[i] = key;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 5. Unified CPU Scene Culling Pipeline
// ---------------------------------------------------------------------------

/**
 * Runs distance -> pixel-size -> frustum (sphere + optional AABB) -> Hi-Z occlusion
 * over an array of scene objects, then builds and sorts 64-bit draw-batch keys.
 *
 * Each object expects:
 *   { id, cx, cy, cz, radius, minX?, minY?, minZ?, maxX?, maxY?, maxZ?,
 *     renderPass?, blendMode?, shaderId?, materialId?, lodLevel?, maxDistance? }
 */
export function cullSceneBatch(objects, camera, hizPyramid = null, options = {}) {
  const opts = options ?? {};
  const defaultMaxDistance = ownProp(opts, 'defaultMaxDistance', Infinity);
  const minPixelSize = ownProp(opts, 'minPixelSize', 0);
  const planeEpsilon = ownProp(opts, 'planeEpsilon', DEFAULT_PLANE_EPSILON);
  const hizDepthBias = ownProp(opts, 'hizDepthBias', DEFAULT_HIZ_DEPTH_BIAS);
  const nearWEps = ownProp(opts, 'nearWEps', DEFAULT_NEAR_W_EPS);
  const ndcDepthMode = ownProp(opts, 'ndcDepthMode', 'gl');

  if (!objects || typeof objects !== 'object') {
    throw new TypeError('cullSceneBatch expected an array-like of objects');
  }
  const objLen = objects.length;
  if (!Number.isInteger(objLen) || objLen < 0 || objLen > MAX_BATCH_LEN) {
    throw new RangeError(`cullSceneBatch objects length ${safeStr(objLen)} exceeds maximum ${MAX_BATCH_LEN}`);
  }

  const viewProj = camera.viewProj;
  const planes = extractFrustumPlanes(viewProj, { ndcDepthMode });
  const visible = [];
  const culledCounts = {
    distance: 0,
    pixelSize: 0,
    frustum: 0,
    hiz: 0,
    total: 0,
  };

  const camPos = camera.pos;
  const camX = camPos[0];
  const camY = camPos[1];
  const camZ = camPos[2];
  const camNear = camera.near;
  const camFar = camera.far;

  const eps = typeof planeEpsilon === 'number' && !Number.isNaN(planeEpsilon) && planeEpsilon > 0 ? planeEpsilon : 0;
  const planeTols = new Float64Array(6);
  if (eps > 0) {
    for (let p = 0; p < 6; p++) {
      planeTols[p] = eps * (1.0 + Math.abs(planes[p * 4 + 3]));
    }
  }

  const doPixelCull = minPixelSize > 0 && Boolean(camera.projection);
  let projIsOrtho = false;
  let projValid = false;
  let projOrthoH = 0;
  let projVh = 0;
  let projFocalPx = 0;
  let projMargin = 1.0;
  if (doPixelCull) {
    const proj = camera.projection;
    const vh = proj.viewportHeightPx;
    if (Number.isFinite(vh) && vh > 0) {
      projVh = vh;
      if (proj.isOrtho) {
        projIsOrtho = true;
        const orthoH = proj.orthoHeightWorld;
        if (Number.isFinite(orthoH) && orthoH > 0) {
          projValid = true;
          projOrthoH = orthoH;
        }
      } else {
        const tanHalfFovY = Math.tan(proj.fovYRadians * 0.5);
        if (tanHalfFovY > 0 && Number.isFinite(tanHalfFovY)) {
          projValid = true;
          projFocalPx = (0.5 * vh) / tanHalfFovY;
          projMargin = Number.isFinite(proj.offAxisMargin) && proj.offAxisMargin >= 1.0
            ? proj.offAxisMargin
            : 1.0;
        }
      }
    }
  }

  const hizBias = Number.isFinite(hizDepthBias) ? Math.max(0.0, hizDepthBias) : DEFAULT_HIZ_DEPTH_BIAS;
  const isD3d = ndcDepthMode === 'd3d';

  for (let i = 0; i < objLen; i++) {
    if (!Object.hasOwn(objects, i)) continue;
    const obj = objects[i];
    if (!obj || typeof obj !== 'object') continue;
    const cx = obj.cx;
    const cy = obj.cy;
    const cz = obj.cz;
    const radius = obj.radius;
    const maxDist = Object.hasOwn(obj, 'maxDistance') && obj.maxDistance !== undefined ? obj.maxDistance : defaultMaxDistance;

    // 1. Distance cull
    const dx = cx - camX;
    const dy = cy - camY;
    const dz = cz - camZ;
    const distSq = dx * dx + dy * dy + dz * dz;
    const distCenter = (!Number.isFinite(distSq) || (distSq === 0 && (dx !== 0 || dy !== 0 || dz !== 0)))
      ? Math.hypot(dx, dy, dz)
      : Math.sqrt(distSq);
    const safeR = Math.max(0, radius);
    const nearestDist = Math.max(0.0, distCenter - safeR);
    if (Number.isFinite(maxDist) && maxDist >= 0 && nearestDist > maxDist) {
      culledCounts.distance++;
      culledCounts.total++;
      continue;
    }

    // 2. Small-object pixel-size cull
    if (doPixelCull && !Number.isNaN(radius)) {
      let pixelDiameter;
      if (safeR === 0) {
        pixelDiameter = 0;
      } else if (!Number.isFinite(safeR) || !projValid) {
        pixelDiameter = Infinity;
      } else if (projIsOrtho) {
        pixelDiameter = (2.0 * safeR / projOrthoH) * projVh;
      } else {
        const rSq = safeR * safeR;
        if (!Number.isFinite(distSq) || !Number.isFinite(rSq) || (distSq === 0 && (dx !== 0 || dy !== 0 || dz !== 0))) {
          if (!Number.isFinite(distCenter) || distCenter <= safeR) {
            pixelDiameter = Infinity;
          } else {
            const ratio = safeR / distCenter;
            pixelDiameter = 2.0 * projFocalPx * (ratio / Math.sqrt(Math.max(0, 1.0 - ratio * ratio))) * projMargin;
          }
        } else if (distSq <= rSq) {
          pixelDiameter = Infinity;
        } else {
          pixelDiameter = 2.0 * projFocalPx * (safeR / Math.sqrt(distSq - rSq)) * projMargin;
        }
      }
      if (pixelDiameter < minPixelSize) {
        culledCounts.pixelSize++;
        culledCounts.total++;
        continue;
      }
    }

    // 3. Frustum cull (sphere first, then AABB if bounds are provided)
    const sphereRes = testSphereFrustumPreTol(planes, planeTols, cx, cy, cz, radius);
    if (sphereRes === CULL_OUTSIDE) {
      culledCounts.frustum++;
      culledCounts.total++;
      continue;
    }

    const hasAabb =
      Object.hasOwn(obj, 'minX') && typeof obj.minX === 'number' &&
      Object.hasOwn(obj, 'maxX') && typeof obj.maxX === 'number' &&
      Object.hasOwn(obj, 'minY') && typeof obj.minY === 'number' &&
      Object.hasOwn(obj, 'maxY') && typeof obj.maxY === 'number' &&
      Object.hasOwn(obj, 'minZ') && typeof obj.minZ === 'number' &&
      Object.hasOwn(obj, 'maxZ') && typeof obj.maxZ === 'number';

    if (hasAabb && sphereRes !== CULL_INSIDE) {
      const aabbRes = testAabbFrustumPreTol(
        planes, planeTols,
        obj.minX, obj.minY, obj.minZ,
        obj.maxX, obj.maxY, obj.maxZ,
      );
      if (aabbRes === CULL_OUTSIDE) {
        culledCounts.frustum++;
        culledCounts.total++;
        continue;
      }
    }

    // 4. Conservative Hi-Z occlusion cull
    if (hizPyramid) {
      const occluded = hasAabb
        ? isAabbHiZOccluded(
            hizPyramid, viewProj,
            obj.minX, obj.minY, obj.minZ,
            obj.maxX, obj.maxY, obj.maxZ,
            hizBias, nearWEps, isD3d,
          )
        : isAabbHiZOccluded(
            hizPyramid, viewProj,
            cx - safeR, cy - safeR, cz - safeR,
            cx + safeR, cy + safeR, cz + safeR,
            hizBias, nearWEps, isD3d,
          );
      if (occluded) {
        culledCounts.hiz++;
        culledCounts.total++;
        continue;
      }
    }

    // 5. Build 64-bit sort key
    const renderPass = Object.hasOwn(obj, 'renderPass') && obj.renderPass !== undefined ? obj.renderPass : RENDER_PASS.OPAQUE;
    const blendMode = Object.hasOwn(obj, 'blendMode') && obj.blendMode !== undefined ? obj.blendMode : BLEND_MODE.OPAQUE;
    const maskedPass = toMaskedU32(renderPass, MASK_3_U32);
    const maskedBlend = toMaskedU32(blendMode, MASK_2_U32);
    const transparent = isTransparentKey(maskedPass, maskedBlend);
    const depth24 = quantizeDepth24(distCenter, camNear, camFar, transparent);
    const shaderId = toMaskedU32(Object.hasOwn(obj, 'shaderId') && obj.shaderId !== undefined ? obj.shaderId : 0, MASK_16_U32);
    const materialId = toMaskedU32(Object.hasOwn(obj, 'materialId') && obj.materialId !== undefined ? obj.materialId : 0, MASK_16_U32);
    const lodLevel = toMaskedU32(Object.hasOwn(obj, 'lodLevel') && obj.lodLevel !== undefined ? obj.lodLevel : 0, MASK_3_U32);
    const sortKey = packSortKey(maskedPass, maskedBlend, shaderId, materialId, lodLevel, depth24, transparent);

    visible.push({
      id: obj.id,
      object: obj,
      distance: distCenter,
      sortKey,
    });
  }

  visible.sort(compareSortKey);
  const visLen = visible.length;
  const sortKeys = new BigUint64Array(visLen);
  for (let i = 0; i < visLen; i++) {
    sortKeys[i] = visible[i].sortKey;
  }

  return { visible, culledCounts, sortKeys, planes };
}
