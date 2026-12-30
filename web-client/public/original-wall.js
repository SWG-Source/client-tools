// Prelit architecture. Original color textures are filtered in encoded space.
// The final transfer keeps the renderer's canvas output convention.
const vertexShader=`
  varying vec3 prelit;
  varying vec2 tc;
  varying float visibility;
  uniform float wallFogDensity;
  #ifdef DETA
    attribute vec2 secondaryUV;
    varying vec2 tcDetail;
  #endif
  void main(){
    prelit=color.rgb;
    tc=uv;
    #ifdef DETA
      tcDetail=secondaryUV;
    #endif
    vec4 view=modelViewMatrix*vec4(position,1.);
    visibility=exp(-dot(view.xyz,view.xyz)*wallFogDensity*wallFogDensity);
    gl_Position=projectionMatrix*view;
  }
`;
const fragmentShader=`
  varying vec3 prelit;
  varying vec2 tc;
  varying float visibility;
  uniform vec3 wallFogColor;
  uniform sampler2D wallTexture;
  #ifdef DETA
    varying vec2 tcDetail;
    uniform sampler2D detailTexture;
  #endif
  #ifdef CUT
    uniform float wallThreshold;
  #endif
  void main(){
    vec4 pixel=texture2D(wallTexture,tc);
    vec3 value=prelit*pixel.rgb;
    float alpha=1.;
    #ifdef DETA
      value*=texture2D(detailTexture,tcDetail).rgb;
    #endif
    #ifdef EMISSION
      value=mix(value,pixel.rgb,pixel.a);
    #endif
    #ifdef CUT
      if(pixel.a<=wallThreshold)discard;
      alpha=pixel.a;
    #endif
    gl_FragColor=sRGBTransferEOTF(vec4(mix(wallFogColor,value,visibility),alpha));
    #include <colorspace_fragment>
  }
`;

export function createOriginalWalls(THREE){
  if(!THREE)return;
  const wallFogColor={value:new THREE.Vector3()},wallFogDensity={value:0};
  function set(room){
    const fog=room?.fog;
    if(fog?.enabled && Number.isFinite(fog.density) && fog.density>0 && Array.isArray(fog.color) && fog.color.length===3 && fog.color.every(Number.isFinite)){
      wallFogColor.value.fromArray(fog.color);
      wallFogDensity.value=fog.density;
    }else{
      wallFogColor.value.set(0,0,0);
      wallFogDensity.value=0;
    }
  }
  function material(wall,geo,map,detail){
    if(!wall || !map?.isTexture || map.colorSpace!==THREE.NoColorSpace || !geo?.index ||
       typeof geo.hasAttribute!=='function' || !geo.hasAttribute('color') || !geo.hasAttribute('uv'))return;
    const blend=wall.kind==='alpha';
    const defines={},uniforms={wallFogColor,wallFogDensity,wallTexture:{value:map}};
    if(wall.kind==='detail'){
      if(!detail?.isTexture || detail.colorSpace!==THREE.NoColorSpace || typeof wall.uv!=='string' || !wall.uv || !geo.attributes?.position)return;
      let values;
      try{values=new Float32Array(Uint8Array.from(atob(wall.uv),c=>c.charCodeAt(0)).buffer);}catch{return;}
      if(values.length!==geo.attributes.position.count*2 || !values.every(Number.isFinite))return;
      geo.setAttribute('secondaryUV',new THREE.BufferAttribute(values,2));
      uniforms.detailTexture={value:detail};
      defines.DETA=1;
    }else if(wall.kind==='lamp')defines.EMISSION=1;
    else if(blend){
      if(!Number.isInteger(wall.threshold) || wall.threshold<0 || wall.threshold>255)return;
      uniforms.wallThreshold={value:wall.threshold/255};
      defines.CUT=1;
    }else if(wall.kind!=='simple')return;
    // The client reflected Z while decoding vertices. Restore front-face
    // winding once on the private geometry, before it is shared by instances.
    const indices=geo.index.array;
    if(!indices)return;
    for(let i=0;i+2<indices.length;i+=3){
      const j=indices[i+1];indices[i+1]=indices[i+2];indices[i+2]=j;
    }
    return new THREE.ShaderMaterial({name:'Original prelit '+wall.kind,defines,uniforms,vertexShader,fragmentShader,
      vertexColors:true,side:THREE.FrontSide,transparent:blend,depthWrite:!blend,toneMapped:false});
  }
  return {set,material};
}
