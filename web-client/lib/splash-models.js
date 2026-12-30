// Render only known models from the selected installation. Meshes and renders
// stay local. No game data is included in the client package.
// The GCW spawner pairs these two frigates. Use the flight models for
// their escorts as well, with the two X-wing spars opened for combat.
export const views = {
  // yaw, elevation in radians. +Z is the bow in each of these meshes.
  cr90: [2.04,.24],
  nebulon: [2.13,.32],
  lancer: [-.95,.39],
  xwing: [2.38,.44],
  tie: [-.65,.32],
};
export const capital = 'star_destroyer';
export const transports = ['yt1300','vt49'];
export const sentries = { ig88: 'frn_statue_ig88_l0.msh', droideka: 'droideka_l0.mgn' };
export const army = { atat:['at_at'], atst:['at_st'], imperial:['stormtrooper'] };
export const boardingModels = ['boarding','boarding-2'];
export const modelIds = [...Object.keys(views), ...transports, 'destroyer', ...Object.keys(army), ...Object.keys(sentries), ...boardingModels];
