// Password tries for share links, counted per visitor (address) and per link, so neither one guesser nor many
// addresses working together get more than a handful of tries at a link's password.
import type { IncomingMessage } from 'node:http';
import { isIPv6 } from 'node:net';

export type Rule = { max: number; windowMs: number };
type Count = { n: number; since: number };

/** One fixed window of tries per name; names whose window ran out are dropped as the map grows. */
function window(rule: Rule, cap: number, now: () => number) {
  const counts = new Map<string, Count>(); // in order of last try, oldest first
  const live = (name: string) => {
    const c = counts.get(name);
    if (c && now() - c.since >= rule.windowMs) { counts.delete(name); return undefined; }
    return c;
  };
  const trim = () => {
    for (const [k, c] of counts) if (now() - c.since >= rule.windowMs) counts.delete(k);
    // Still full (a flood of made-up addresses or links): forget the least recently tried. Memory stays bounded; a
    // guesser who wants a link's count forgotten has to send `cap` other tries first, each one counted too.
    for (const k of counts.keys()) { if (counts.size <= cap) break; counts.delete(k); }
  };
  return {
    /** Seconds until `name` may try again, or 0. */
    wait(name: string) {
      const c = live(name);
      return c && c.n >= rule.max ? Math.ceil((c.since + rule.windowMs - now()) / 1000) : 0;
    },
    add(name: string) {
      const c = live(name) ?? { n: 0, since: now() };
      counts.delete(name);
      counts.set(name, { n: c.n + 1, since: c.since });
      if (counts.size > cap) trim();
    },
    remove(name: string) {
      const c = live(name);
      if (c && c.n > 1) counts.set(name, { ...c, n: c.n - 1 }); else counts.delete(name);
    },
  };
}

export const PER_ADDRESS: Rule = { max: 10, windowMs: 15 * 60_000 };
export const PER_LINK: Rule = { max: 30, windowMs: 60 * 60_000 };

/**
 * `begin` before asking Immich: counted up front, so tries sent together count too. Then `wrong` keeps the count,
 * `right` gives the try back (a visitor who knows the password isn't charged for it) and so does `failed` (Immich
 * down: not a guess).
 */
export function passwordTries({ perAddress = PER_ADDRESS, perLink = PER_LINK, cap = 50_000, now = Date.now } = {}) {
  const addresses = window(perAddress, cap, now), links = window(perLink, cap, now);
  const giveBack = (address: string, link: string) => { addresses.remove(address); links.remove(link); };
  return {
    /** Seconds to wait when over either limit (nothing counted), else 0 and the try is counted. */
    begin(address: string, link: string) {
      const wait = Math.max(addresses.wait(address), links.wait(link));
      if (wait) return wait;
      addresses.add(address); links.add(link);
      return 0;
    },
    right: giveBack,
    failed: giveBack,
  };
}

/**
 * The visitor's address. Behind a reverse proxy, name the header it sets (SHARE_IP_HEADER, e.g. cf-connecting-ip or
 * x-real-ip); with x-forwarded-for the last entry is used, the one the proxy added itself. Never a header the
 * visitor could set when none is configured. IPv6 counts by /64, what one home or phone is usually given.
 */
export function clientAddress(req: IncomingMessage, header = '') {
  const named = header ? req.headers[header.toLowerCase()] : undefined;
  const raw = (Array.isArray(named) ? named.at(-1) : named)?.split(',').at(-1)?.trim() || req.socket.remoteAddress || '';
  const ip = raw.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  if (!isIPv6(ip)) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const parts = head ? head.split(':') : [];
  const fill = 8 - parts.length - (tail ? tail.split(':').length : 0);
  const full = ip.includes('::') ? [...parts, ...Array(fill).fill('0'), ...(tail ? tail.split(':') : [])] : parts;
  return full.slice(0, 4).map((p) => p.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
