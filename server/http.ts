import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream';

// Hosts the app answers to. Anything else (e.g. a DNS-rebinding page) is refused.
// Tailscale addresses: IPv4 100.64.0.0/10, IPv6 fd7a:115c:a1e0::/48.
const isTailscaleIp = (name: string) => {
  const v4 = name.match(/^100\.(\d+)\.\d+\.\d+$/);
  return (v4 !== null && Number(v4[1]) >= 64 && Number(v4[1]) <= 127) || name.startsWith('fd7a:115c:a1e0:');
};
// Your own domain in front of a reverse proxy, e.g. DECLUTTER_HOST=declutter.example.com.
const customHost = process.env.DECLUTTER_HOST?.trim().toLowerCase() ?? '';
export const hostAllowed = (host = '', custom = customHost) => {
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  // The custom domain is one exact name, never a suffix; unset allows nothing extra.
  return ['localhost', '127.0.0.1', '::1'].includes(name) || name.endsWith('.ts.net') || isTailscaleIp(name)
    || (custom !== '' && name === custom);
};

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

export const decode = (x: string) => {
  try { return decodeURIComponent(x); } catch { throw new HttpError(400, 'Malformed address'); }
};

// Enough for the biggest real body (a few thousand asset ids); anything past it is refused before it fills memory.
export const MAX_JSON_BYTES = 1 << 20;

export async function readJson(req: IncomingMessage, limit = MAX_JSON_BYTES): Promise<any> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'JSON required');
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, 'Request too large');
  // Counted in bytes as they arrive (a chunked body has no length up front). On overflow the listener goes and the
  // rest is drained unbuffered, so the 413 still reaches the client instead of a reset connection.
  const raw = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (c: Buffer) => {
      size += c.length;
      if (size <= limit) return void chunks.push(c);
      req.off('data', onData).off('end', onEnd);
      req.resume();
      reject(new HttpError(413, 'Request too large'));
    };
    const onEnd = () => resolve(Buffer.concat(chunks).toString('utf8')); // joined first: a character split across chunks stays whole
    req.on('data', onData).on('end', onEnd).once('error', reject);
  });
  let body: unknown;
  try { body = raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, 'Invalid JSON'); }
  if (body === null || typeof body !== 'object') throw new HttpError(400, 'A JSON object is required'); // e.g. null, 7
  return body;
}

// pipeline() tears down both ends on error/close; a dropped upstream must never crash the server.
export const stream = (src: NodeJS.ReadableStream, res: ServerResponse) => pipeline(src, res, () => {});
