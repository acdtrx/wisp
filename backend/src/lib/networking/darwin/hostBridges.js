/**
 * Host bridge enumeration stubs (macOS dev — no /sys/class/net or /proc).
 */

export async function listHostBridges() {
  return [];
}

/** macOS dev has no host bridges to check the override against. */
export async function checkDefaultBridgeOverride() {
  return null;
}

export async function getDefaultBridge() {
  return null;
}

export async function ipv4CidrFromProcFibTrie() {
  return null;
}

export async function ipv6GlobalCidrFromProcIfInet6() {
  return null;
}
