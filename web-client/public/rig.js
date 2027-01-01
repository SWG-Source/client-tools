// Geometry, materials and animation clips can be shared. Bones, inverse
// matrices and playheads are per instance, even for two identical guards.
export function prepareRig(THREE, input) {
  const {joints,clips}=input||{};
  if(!Array.isArray(joints)||!joints.length||!clips||typeof clips!=='object')return;
  const q = value => new THREE.Quaternion().fromArray(value).normalize();
  const boneData = joints.map(({pre,post,bind,parent,t})=>{
    const lhs=q(post),rhs=q(bind).multiply(q(pre));
    return {parent,t,lhs,rhs,rest:lhs.clone().multiply(rhs)};
  });
  const actions = {};
  for(const [type,clip] of Object.entries(clips)){
    if(!Array.isArray(clip?.tracks))continue;
    const tracks=[];
    for(const track of clip.tracks){
      if(!track || typeof track!=='object')continue;
      const {bone,times,values,offsets}=track;
      if(!Number.isInteger(bone)||bone<0||bone>=boneData.length||
         (!Array.isArray(values)&&!ArrayBuffer.isView(values))||values.length%4!==0||
         !Array.isArray(offsets))continue;
      const {lhs,rhs,t}=boneData[bone];
      const quaternions=[], rot=new THREE.Quaternion();
      for(let i=0;i<values.length;i+=4){
        rot.fromArray(values,i).normalize().premultiply(lhs).multiply(rhs).normalize();
        rot.toArray(quaternions,i);
      }
      const path='joint_'+bone;
      tracks.push(new THREE.QuaternionKeyframeTrack(path+'.quaternion',times,quaternions));
      for(const offset of offsets){
        if(!offset || !Array.isArray(offset.v) || ![0,1,2].includes(offset.axis))continue;
        const {axis,t:keys,v}=offset;
        tracks.push(new THREE.NumberKeyframeTrack(path+'.position['+'xyz'[axis]+']',keys,v.map(value=>value+t[axis])));
      }
    }
    actions[type]={clip:new THREE.AnimationClip(type,clip.duration,tracks),speed:clip.speed};
  }
  return {boneData,actions};
}

export function createActor(THREE, meshes, {boneData,actions}) {
  const root = new THREE.Group();
  const bones=[];
  for(const {parent,t,rest} of boneData){
    const bone=new THREE.Bone();
    bone.name='joint_'+bones.length;
    bone.position.fromArray(t);
    bone.quaternion.copy(rest);
    (bones[parent]||root).add(bone);
    bones.push(bone);
  }
  root.updateMatrixWorld(true);
  const skeleton=new THREE.Skeleton(bones);
  for(const {geometry,material} of meshes){
    if(!geometry.hasAttribute('skinIndex')){
      root.add(new THREE.Mesh(geometry,material));
      continue;
    }
    const mesh=new THREE.SkinnedMesh(geometry,material);
    mesh.bind(skeleton,new THREE.Matrix4());
    // The animated head and limbs can extend past the rest-pose bounds.
    mesh.frustumCulled=false;
    root.add(mesh);
  }
  const mixer = new THREE.AnimationMixer(root);
  const states=Object.fromEntries(Object.entries(actions).map(([key,{clip,speed}])=>
    [key,{action:mixer.clipAction(clip),speed}]));
  let current;
  root.animate = (dt,speed) => {
    if(!Number.isFinite(dt)||dt<0)return;
    speed=Number.isFinite(speed)&&speed>0?speed:0;
    const next = speed>2.75 && states.run || speed>0.12 && (states.walk||states.run) || states.idle;
    if(!next){
      if(current){mixer.stopAllAction();current=undefined;}
      return;
    }
    if(next!==current){
      const previous=current;
      const action=next.action.reset().play();
      if(previous){
        if(previous!==states.idle && next!==states.idle){
          const prevDuration=previous.action.getClip().duration;
          action.time=prevDuration>0?previous.action.time/prevDuration*action.getClip().duration:0;
        }
        action.crossFadeFrom(previous.action,0.16,false);
      }else if(next===states.idle){
        const d=action.getClip().duration;
        if(Number.isFinite(d)&&d>0)action.time=Math.random()*d;
      }
      current=next;
    }
    next.action.timeScale=next===states.idle ? 1 : Math.min(1.6,Math.max(0.65,speed/(next.speed||speed)));
    mixer.update(dt);
  };
  root.release=()=>{
    mixer.stopAllAction();
    mixer.uncacheRoot(root);
    skeleton.dispose();
  };
  root.animate(0,0);
  return root;
}
