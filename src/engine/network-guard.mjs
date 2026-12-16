import net from 'node:net';
import dns from 'node:dns/promises';

export const PRIVATE_HOST = /^(localhost$|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$|\[?f[cd])/i;

const PRIVATE_V6 = new net.BlockList();
PRIVATE_V6.addAddress('::', 'ipv6');                 // unspecified
PRIVATE_V6.addAddress('::1', 'ipv6');                // loopback
PRIVATE_V6.addSubnet('::ffff:0:0', 96, 'ipv6');      // IPv4-mapped forms the parser above did not unwrap
PRIVATE_V6.addSubnet('64:ff9b::', 96, 'ipv6');       // NAT64: can reach internal IPv4
PRIVATE_V6.addSubnet('fc00::', 7, 'ipv6');           // unique local
PRIVATE_V6.addSubnet('fe80::', 10, 'ipv6');          // link-local
PRIVATE_V6.addSubnet('fec0::', 10, 'ipv6');          // deprecated site-local
PRIVATE_V6.addSubnet('ff00::', 8, 'ipv6');           // multicast

export function isPrivateIp(ip) {
  if (!ip || typeof ip !== 'string') return true;
  let target = ip.trim().replace(/^\[|\]$/g, '');
  const lower = target.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice(7);
    if (net.isIPv4(tail)) {
      target = tail;
    } else {
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
      if (hex) {
        const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
        target = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
      }
    }
  }
  if (net.isIPv4(target)) {
    const parts = target.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    return (
      parts[0] === 0 || // 0.0.0.0/8
      parts[0] === 10 || // 10.0.0.0/8
      parts[0] === 127 || // 127.0.0.0/8
      (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) || // 100.64.0.0/10 CGNAT
      (parts[0] === 169 && parts[1] === 254) || // 169.254.0.0/16 Link-local
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || // 172.16.0.0/12
      (parts[0] === 192 && parts[1] === 168) || // 192.168.0.0/16
      (parts[0] === 192 && parts[1] === 0 && parts[2] === 2) || // 192.0.2.0/24 documentation
      (parts[0] === 198 && parts[1] === 51 && parts[2] === 100) || // 198.51.100.0/24 documentation
      (parts[0] === 203 && parts[1] === 0 && parts[2] === 113) || // 203.0.113.0/24 documentation
      parts[0] >= 224 // 224.0.0.0+ Multicast & Future/Broadcast
    );
  }
  if (net.isIPv6(target)) {
    // Matched by address, not by spelling: "0:0:0:0:0:0:0:1" and "0::1" are
    // loopback too, and a string prefix check let them through.
    try { return PRIVATE_V6.check(target, 'ipv6'); } catch { return true; }
  }
  return true; // Not a valid IP, treat as unsafe
}

export async function isSafePublicHost(hostname, lookupFn = dns.lookup) {
  if (!hostname || typeof hostname !== 'string') return false;
  const host = hostname.trim().replace(/^\[|\]$/g, '');
  if (PRIVATE_HOST.test(host)) return false;
  if (net.isIP(host)) {
    return !isPrivateIp(host);
  }
  try {
    const result = await lookupFn(host, { all: true });
    const addresses = Array.isArray(result) ? result : [result];
    if (!addresses.length) return false;
    for (const entry of addresses) {
      const addr = entry?.address || entry;
      if (!addr || isPrivateIp(addr)) return false;
    }
    return true;
  } catch {
    return false;
  }
}
