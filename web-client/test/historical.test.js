import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {Assets} from '../lib/assets.js';

const names=['texture/test.dds','appearance/mesh/entry.msh','shader/test.sht','palette/test.pal',
  'terrain/rori.trn','clientdata/test.cdf','object/test.iff','interiorlayout/test.ilf','snapshot/test.ws',
  'customization/test.iff','misc/example.iff','string/en/test.stf','abstract/slot/arrangement/test.iff'];
const external='texture/missing.dds';
const put=(dir,name,data)=>{
  mkdirSync(dirname(join(dir,name)),{recursive:true});
  writeFileSync(join(dir,name),data);
};
function archive(dir,sku,filename,marker,paths=names) {
  const file=Buffer.from(filename+'\0');
  const header=Buffer.alloc(36);
  header.write(' COT1000');
  const rows=[],labels=[],data=[];
  let pos=1;
  for (const path of paths) {
    const entry=Buffer.alloc(24);
    entry.writeUInt32LE(path.length,8);
    entry.writeUInt32LE(pos,12);
    const bytes=Buffer.from(marker+path);
    entry.writeUInt32LE(bytes.length,16);
    rows.push(entry);labels.push(Buffer.from(path+'\0'));data.push(bytes);pos+=bytes.length;
  }
  const table=Buffer.concat(labels);
  [0,paths.length,24*paths.length,table.length,table.length,1,file.length]
    .forEach((n,i)=>header.writeUInt32LE(n,8+i*4));
  put(dir,'sku'+sku+'_client.toc',Buffer.concat([header,file,...rows,table]));
  put(dir,filename,Buffer.concat([Buffer.alloc(1),...data]));
}
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'historical-assets-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const install=join(root,'client'),data=join(root,'dev');
  archive(install,0,'patch_00.tre','stock ');
  put(install,'custom.cfg','[SharedFile]\nsearchPath_00_99=mods\n');
  for (const path of [...names,external]) {
    put(data,path,'extracted');put(install,path,'local');put(join(install,'mods'),path,'mod');
  }
  return {install,data};
}
test('Historical accepts only archival scene data and artwork, including on missing files',t=>{
  const {install,data}=fixture(t);
  const a=new Assets(data,install);
  for (const path of names) {
    assert.equal(a.file(path).toString(),'stock '+path);
    assert.equal(a.sourceInfo(path).archive,'patch_00.tre');
  }
  assert.equal(a.file(external),undefined);
  assert.equal(a.sourceInfo(external),undefined);
  rmSync(join(install,'patch_00.tre'));
  assert.equal(a.file(names[0]),undefined);
  assert.equal(a.file('clientdata/test.cdf'),undefined);
  assert.equal(new Assets(data,null).file(names[0]),undefined);
});
test('A later SKU can update scene files from a registered custom server archive',t=>{
  const {install,data}=fixture(t);
  for (const filename of ['local-assets.tre','Custom Server 1.2.tre','server_patch_01.tre']) {
    archive(install,1,filename,'server ',[...names,external]);
    const a=new Assets(data,install);
    for (const path of [...names,external]) {
      assert.equal(a.file(path).toString(),'server '+path);
      assert.equal(a.sourceInfo(path).archive,filename);
    }
  }
  archive(install,1,'patch_sku1_03.tre','later ',[...names,external]);
  const b=new Assets(data,install);
  assert.equal(b.file(external).toString(),'later '+external);
  assert.equal(b.sourceInfo(names[0]).archive,'patch_sku1_03.tre');
});
