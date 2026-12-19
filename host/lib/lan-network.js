import os from 'node:os';

/** Parses a dotted-quad IPv4 address to an unsigned 32-bit integer, or null. */
function ipv4ToInt(address) {
  if (typeof address !== 'string') return null;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address.trim());
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return null;
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

const PRIVATE_RANGES = [
  ['10.0.0.0', '10.255.255.255'],
  ['172.16.0.0', '172.31.255.255'],
  ['192.168.0.0', '192.168.255.255'],
];

/** RFC1918 private IPv4 only. Loopback, link-local, CGNAT and public addresses are excluded. */
export function isPrivateIpv4(address) {
  const value = ipv4ToInt(address);
  if (value === null) return false;
  return PRIVATE_RANGES.some(([start, end]) => value >= ipv4ToInt(start) && value <= ipv4ToInt(end));
}

function isLoopbackIpv4(address) {
  const value = ipv4ToInt(address);
  return value !== null && (value >>> 24) === 127;
}

/**
 * Lists assignable LAN candidates from os.networkInterfaces()-shaped data.
 * Only non-internal, private IPv4 entries are returned; callers let the user pick.
 */
export function listLanCandidates(interfaces = os.networkInterfaces()) {
  const result = [];
  const seen = new Set();
  for (const [name, entries] of Object.entries(interfaces || {})) {
    for (const entry of entries || []) {
      if (!entry || entry.internal === true) continue;
      if (!(entry.family === 'IPv4' || entry.family === 4)) continue;
      const address = typeof entry.address === 'string' ? entry.address.trim() : '';
      if (!isPrivateIpv4(address) || seen.has(address)) continue;
      seen.add(address);
      result.push({ name, address, netmask: typeof entry.netmask === 'string' ? entry.netmask : '' });
    }
  }
  return result;
}

function lanError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Accepts only a private IPv4 address currently assigned to a non-internal local
 * interface. Loopback is accepted only when the caller explicitly opts in (tests).
 */
export function assertBindablePrivateIpv4(address, { interfaces = os.networkInterfaces(), allowLoopback = false } = {}) {
  const normalized = typeof address === 'string' ? address.trim() : '';
  if (!normalized) throw lanError('NOT_PRIVATE_IPV4', 'a private IPv4 bind address is required');

  if (allowLoopback && isLoopbackIpv4(normalized)) {
    const assignedLoopback = Object.values(interfaces || {}).some((entries) => (entries || []).some((entry) =>
      entry && entry.internal === true && (entry.family === 'IPv4' || entry.family === 4) && String(entry.address) === normalized));
    if (!assignedLoopback) throw lanError('ADDRESS_NOT_ASSIGNED', `${normalized} is not an assigned loopback address`);
    return normalized;
  }

  if (!isPrivateIpv4(normalized)) {
    throw lanError('NOT_PRIVATE_IPV4', `${normalized} is not a private IPv4 LAN address`);
  }
  if (!listLanCandidates(interfaces).some((candidate) => candidate.address === normalized)) {
    throw lanError('ADDRESS_NOT_ASSIGNED', `${normalized} is not assigned to an active local network interface`);
  }
  return normalized;
}
