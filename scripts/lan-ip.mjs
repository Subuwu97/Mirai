// Finds this computer's address on the local network (e.g. 192.168.1.50), so other devices can reach the suite
// without anyone typing an IP into setup. Virtual adapters (Docker, VMs, VPNs, WSL) are skipped.
import os from 'node:os';

const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|vboxnet|tailscale|zt|utun|tun|tap|wg|lxc|lxd|cni|flannel)|vethernet|vmware|virtualbox|hyper-v|wsl|zerotier/i;

/** Lower is better: home networks first, then other private ranges, then anything else. */
function rank(ip) {
  if (/^192\.168\./.test(ip)) return 0;
  if (/^10\./.test(ip)) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return /^172\.17\./.test(ip) ? 4 : 2; // 172.17.x is usually Docker
  if (/^169\.254\./.test(ip)) return 9; // no DHCP lease yet
  return 3;
}

export function detectLanIp() {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      found.push({ ip: a.address, score: rank(a.address) + (VIRTUAL.test(name) ? 5 : 0) });
    }
  }
  found.sort((x, y) => x.score - y.score);
  return found.find((f) => f.score < 9)?.ip || null;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) console.log(detectLanIp() || 'none');
