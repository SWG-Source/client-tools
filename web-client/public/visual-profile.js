// The scene looks as the original client draws it.
// simpleCamera and contactShadow are the camera and the soft shadow of the first browser view. Both are off, and nothing
// on the page or in a saved file turns them on; the code for them stays.
export const sceneProfile = Object.freeze({
  antialias: false, simpleCamera: false, contactShadow: false, horizontalFov: 60
});

// Legacy Camera uses fovY = fovX * height / width. Match its projection
// on desktop. On narrower windows retain the 4:3 vertical framing and crop
// horizontally, avoiding an impossible vertical angle in portrait mode.
export function projectView(camera, aspect, profile) {
  const ratio = Math.max(.1, Number.isFinite(aspect) && aspect > 0 ? aspect : 1);
  const degree = Math.PI / 180;
  camera.aspect = ratio;
  if (profile?.horizontalFov) {
    camera.fov = profile.horizontalFov / Math.max(4/3, ratio);
    const scale = Math.tan(profile.horizontalFov * degree / 2) / Math.tan(camera.fov * degree / 2);
    camera.aspect = scale * Math.min(1, ratio / (4/3));
  } else {
    camera.fov = 71;
  }
  camera.updateProjectionMatrix();
}

// camera/freechasecamera.iff in patch_33_client_00.tre. No user.cfg
// zoom multiplier. Index zero is first person.
export const chaseStops = Object.freeze([0, .5, .75, 1.25, 2, 3, 4, 5, 6, 7.25, 8.5, 9.75, 11, 12.5, 14]);
export const fallbackChase=Object.freeze({
  stops:chaseStops, start:3, first:.5, anchor:Object.freeze([.4,1.7,0])
});
export function nextChase(index,delta,stops=chaseStops) {
  if(!Array.isArray(stops)||!stops.length)return 0;
  const base=Number.isFinite(index)?index:0;
  const step=Number.isFinite(delta)?Math.sign(delta):0;
  return Math.max(0, Math.min(stops.length-1, base + step));
}

export function chaseZoom(from,to) {
  const value=from+.2*(to-from);
  return Math.abs(to-value)<.0001?to:value;
}
