// Fixture-only transparent observation of the real renderer owner. The
// production bootstrap, exact client route and host acquire function stay intact.
import {createSharedGl as create} from '../public/native/native-shared-gl.mjs';
export function createSharedGl(gl) {
  const renderer=create(gl);
  window.classicProof.owner(gl,renderer);
  return renderer;
}
