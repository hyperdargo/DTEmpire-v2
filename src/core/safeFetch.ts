import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(net, bits, 'ipv4');

/** Only global unicast IPv6 (2000::/3) is allowed, minus tunnelling ranges that can embed private IPv4. */
const v6Allowed = new BlockList();
v6Allowed.addSubnet('2000::', 3, 'ipv6');
const v6Blocked = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) v6Blocked.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return v6Allowed.check(address, 'ipv6') && !v6Blocked.check(address, 'ipv6');
  return false;
}

/** Validates at connect time, so a DNS answer cannot change between the check and the request. */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, result) => {
    const addresses = result as unknown as LookupAddress[];
    if (error) return callback(error, '', 0);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) return callback(new Error('Blocked address'), '', 0);
    if (options.all) return callback(null, addresses as never);
    return callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export interface SafeFetchOptions { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; maxBytes?: number; timeoutMs?: number; maxRedirects?: number }
export interface SafeResponse { status: number; headers: http.IncomingHttpHeaders; body: Buffer }

/** HTTP client for user-influenced URLs: public hosts only, size and time limits, redirects re-checked. */
export async function safeFetch(input: string, options: SafeFetchOptions = {}): Promise<SafeResponse> {
  let url = parse(input);
  for (let hop = 0; hop <= (options.maxRedirects ?? 3); hop++) {
    const response = await once(url, options);
    const location = response.headers.location;
    if (response.status < 300 || response.status >= 400 || !location) return response;
    const next = parse(new URL(location, url).href);
    if (next.origin !== url.origin) options = { ...options, method: 'GET', headers: {}, body: undefined };
    url = next;
  }
  throw new Error('Too many redirects');
}

function parse(input: string): URL {
  const url = new URL(input);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Unsupported protocol');
  if (url.username || url.password) throw new Error('Credentials in URL are not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host)) throw new Error('Blocked address');
  return url;
}

function once(url: URL, options: SafeFetchOptions): Promise<SafeResponse> {
  const max = options.maxBytes ?? 1_000_000;
  const timeout = options.timeoutMs ?? 10_000;
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(url, { method: options.method ?? 'GET', headers: { 'user-agent': 'DTEmpireBot/3', ...options.headers }, lookup: guardedLookup, signal: AbortSignal.timeout(timeout) }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > max) { reject(new Error('Response too large')); request.destroy(); return; }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    // Rejecting after `end` has resolved is harmless; without these two a 101 or a cut connection would hang forever.
    request.on('upgrade', (_res, socket) => { socket.destroy(); reject(new Error('Unexpected protocol upgrade')); });
    request.on('close', () => reject(new Error('Connection closed early')));
    request.on('error', reject);
    request.end(options.body);
  });
}
