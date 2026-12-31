const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const http = require('node:http');

async function windowsProxy() {
  const script = `$settings=Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    if ($settings.ProxyEnable -eq 1) { $settings.ProxyServer }`;
  const {stdout} = await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:3000});
  const value = stdout.trim();
  const address = value.match(/(?:^|;)https=([^;]+)/i)?.[1] || value;
  if (!/^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/i.test(address)) return null;
  return new URL(address.includes('://') ? address : `http://${address}`).origin;
}

function createProxyRefresh({read=windowsProxy,apply=http.setGlobalProxyFromEnv,now=Date.now} = {}) {
  let check,checkedAt = -Infinity;
  let current = process.env.https_proxy || process.env.HTTPS_PROXY;
  return async function refresh() {
    if (!apply || (read === windowsProxy && process.platform !== 'win32')) return 'unchanged';
    if (now()-checkedAt >= 4000) {
      checkedAt = now();
      check = read().then(address => {
        if (!address || address === current) return 'unchanged';
        apply({HTTPS_PROXY:address,HTTP_PROXY:address,NO_PROXY:'127.0.0.1,localhost'});
        current = address;
        return 'refreshed';
      }).catch(() => 'unavailable');
    }
    return check;
  };
}

module.exports = {createProxyRefresh};
