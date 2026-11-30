const fs = require('node:fs');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

function imagePreflightError(message) {
  const error = Error(message);
  error.permanentPreflight = true;
  return error;
}
async function convertWebp(file,{root,execute = promisify(execFile)} = {}) {
  const original = fs.readFileSync(file);
  if (original.length < 12 || original.toString('ascii',0,4) !== 'RIFF'
      || original.toString('ascii',8,12) !== 'WEBP')
    throw imagePreflightError('Original WebP image has an invalid header');
  if (original.length > 20_000_000) throw imagePreflightError('Original WebP image exceeds conversion size limit');
  const python = path.join(root,'telegram','runtime',process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  let result;
  try {
    result = await execute(python,[path.join(__dirname,'convert_webp.py'),file],
      {windowsHide:true,timeout:15000,maxBuffer:5_100_000,encoding:'buffer'});
  } catch (failure) {
    const reason = Buffer.from(failure.stderr || '').toString('utf8').trim();
    if (failure.code === 2 && ['WEBP_INVALID','WEBP_ANIMATED','IMAGE_TOO_LARGE'].includes(reason))
      throw imagePreflightError(`WebP conversion rejected: ${reason}`);
    throw Error(failure.code === 'ENOENT' || reason === 'IMAGE_CONVERTER_UNAVAILABLE'
      ? 'WebP converter unavailable; Telegram Python runtime with Pillow is required'
      : 'WebP conversion failed or timed out; retry required');
  }
  const bytes = Buffer.from(result.stdout);
  if (!bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))
    throw Error('WebP converter returned an invalid PNG');
  if (bytes.length > 5_000_000) throw imagePreflightError('Converted PNG exceeds 5 MB direct upload limit');
  return {bytes,fileName:`${path.parse(file).name}.png`};
}
module.exports = {convertWebp,imagePreflightError};
