import assert from 'node:assert/strict';
import test from 'node:test';
import {cp,copyFile,mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

test('the portable client loads its asset code and Three from the packaged files alone',async t=>{
  const root=await mkdtemp(join(tmpdir(),'swg-portable-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const src=file=>new URL('../'+file,import.meta.url);
  const spec=await readFile(src('host/PackageClient.ps1'),'utf8');
  const vendor=[...spec.matchAll(/'(node_modules\/three\/[\w./-]+)'/g)].map(m=>m[1]);
  assert(vendor.includes('node_modules/three/build/three.core.js'));
  await mkdir(join(root,'node_modules/three/build'),{recursive:true});
  for(const file of ['package.json',...vendor]){
    assert(!file.includes('..'));
    await copyFile(src(file),join(root,file));
  }
  for(const dir of ['lib','public'])await cp(src(dir),join(root,dir),{recursive:true});
  const load=file=>import(pathToFileURL(join(root,file)));
  const {Assets}=await load('lib/assets.js');
  const {previewScene}=await load('lib/scene.js');
  assert.equal(typeof Assets,'function');
  assert.equal(typeof previewScene,'function');
  const THREE=await load('node_modules/three/build/three.module.js');
  assert.equal(new THREE.Vector3(3,4,0).length(),5);
});
