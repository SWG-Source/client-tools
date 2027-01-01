// Both the form and the gateway accept a single numeric IPv4 destination.
export function validHost(host) {
  if (typeof host !== 'string' || host.length > 15) return false;
  const parts = host.split('.');
  return parts.length === 4 && parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
    && Number(parts[0]) > 0 && Number(parts[0]) < 224
    && !host.startsWith('169.254.') && parts[3] !== '255';
}

// Native also accepts a DNS host name. The form and gateway accept a conventional name
// (letters, digits and hyphens, at least one dot, an alphabetic top label); the gateway resolves
// it to IPv4 and applies validHost to the answer, so a name reaches nothing a typed address could not.
export function validHostName(name) {
  if (typeof name !== 'string' || name.length > 253 || name.length < 3) return false;
  const labels = name.toLowerCase().replace(/\.$/, '').split('.');
  return labels.length >= 2 && /^[a-z]{2,63}$/.test(labels.at(-1)) &&
    labels.every(l => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
}

// For the server the native client joins: also the bare name of a computer in the player's own network.
export function validServerName(name) {
  return validHostName(name) || typeof name === 'string' && /^(?!0x)(?=.*[a-z])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(name);
}

export function validPort(port) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}
