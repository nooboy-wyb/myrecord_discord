const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {convertWebp} = require('../scripts/qq/core/image_upload.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'qq image conversion '));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file = path.join(root,'original.webp');
  const bytes = Buffer.from('524946460400000057454250','hex');
  fs.writeFileSync(file,bytes);
  return {root,file,bytes};
}
test('WebP conversion produces a PNG upload without changing original and bounds the child',async t=>{
  const {root,file,bytes} = fixture(t);
  const png = Buffer.from('89504e470d0a1a0a0102','hex');
  const result = await convertWebp(file,{root,execute:async (python,args,options)=>{
    assert(python.startsWith(root));
    assert.equal(args[1],file);
    assert.equal(options.windowsHide,true);
    assert.equal(options.timeout,15000);
    assert.equal(options.encoding,'buffer');
    return {stdout:png};
  }});
  assert.equal(result.fileName,'original.png');
  assert.deepEqual(result.bytes,png);
  assert.deepEqual(fs.readFileSync(file),bytes);
});
test('corrupt headers fail permanently before launching conversion',async t=>{
  const {root,file} = fixture(t);
  fs.writeFileSync(file,'not an image');
  await assert.rejects(convertWebp(file,{root,execute:()=>assert.fail('must not execute')}),
    error=>error.permanentPreflight===true);
});
test('invalid, animated and oversized images stop retrying; runtime failures remain retryable',async t=>{
  const {root,file} = fixture(t);
  for (const reason of ['WEBP_INVALID','WEBP_ANIMATED','IMAGE_TOO_LARGE']) {
    await assert.rejects(convertWebp(file,{root,execute:async()=>{
      throw Object.assign(Error('private path'),{code:2,stderr:Buffer.from(reason)});
    }}),error=>error.permanentPreflight===true && !error.message.includes('private'));
  }
  for (const failure of [Object.assign(Error('private path'),{code:'ENOENT'}),
    Object.assign(Error('private path'),{killed:true}),
    Object.assign(Error('private path'),{code:3,stderr:Buffer.from('IMAGE_CONVERTER_UNAVAILABLE')})]) {
    await assert.rejects(convertWebp(file,{root,execute:async()=>{throw failure;}}),
      error=>!error.permanentPreflight && !error.message.includes('private'));
  }
});
test('converter output must be a PNG and remain inside direct upload size limit',async t=>{
  const {root,file} = fixture(t);
  await assert.rejects(convertWebp(file,{root,execute:async()=>({stdout:Buffer.from('bad')})}),/invalid PNG/);
  const oversized = Buffer.alloc(5_000_001);
  Buffer.from('89504e470d0a1a0a','hex').copy(oversized);
  await assert.rejects(convertWebp(file,{root,execute:async()=>({stdout:oversized})}),
    error=>error.permanentPreflight===true);
});
