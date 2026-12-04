import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Face } from './immich.ts';

/** Counts faces whose eyes are both closed, via the MediaPipe helper in eyes.py. `null` = no reading. */
export type Eyes = { closedEyes(img: Buffer, faces: Face[]): Promise<number | null>; stop(): void };

/**
 * Starts the helper on the first question, then keeps it for the scan. Any failure (missing program,
 * crash, bad reply, no answer within timeoutMs) gives null and stops asking: bursts fall back to sharpness.
 */
export function startEyes(o: { cmd?: string[]; timeoutMs?: number } = {}): Eyes {
  const cmd = o.cmd ?? [process.env.EYES_PYTHON ?? 'python3', fileURLToPath(new URL('./eyes.py', import.meta.url))];
  const timeoutMs = o.timeoutMs ?? 60_000;
  let child: ChildProcess | null = null;
  let dead = false;
  let waiting: ((line: string | null) => void) | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const answer = (line: string | null) => { const w = waiting; waiting = null; w?.(line); };
  const fail = (why: string) => {
    if (!dead) console.warn(`eye check off for this scan (bursts go by sharpness): ${why}`);
    dead = true; child?.kill(); answer(null);
  };
  const ask = (req: string) => new Promise<string | null>((resolve) => {
    if (!child) {
      try {
        child = spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] });
      } catch (e) {
        fail(String(e)); return resolve(null);
      }
      child.on('error', (e) => fail(e.message));
      child.on('exit', (code) => fail(`helper exited (${code})`));
      child.stdin!.on('error', () => fail('helper stopped reading')); // EPIPE once it has died
      createInterface({ input: child.stdout! }).on('line', answer);
    }
    const t = setTimeout(() => fail(`no answer in ${timeoutMs / 1000} s`), timeoutMs);
    waiting = (line) => { clearTimeout(t); resolve(line); };
    child.stdin!.write(req + '\n');
  });

  return {
    closedEyes(img, faces) {
      if (!faces.length) return Promise.resolve(0);
      const p = queue.then(async () => {
        if (dead) return null;
        const line = await ask(JSON.stringify({ image: img.toString('base64'), faces }));
        if (line === null) return null;
        try {
          const r = JSON.parse(line);
          if (Number.isInteger(r?.closed)) return r.closed as number;
        } catch { /* garbage: fail below */ }
        fail(`bad reply: ${line.slice(0, 200)}`);
        return null;
      });
      queue = p;
      return p;
    },
    stop() { dead = true; child?.kill(); },
  };
}
