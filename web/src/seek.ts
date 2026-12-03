type Seekable = { seeking: boolean; currentTime: number };

/** Seeks one at a time, latest wins. Dragging the bar fires a change per pixel; seeking on each one cancels the fetch
 *  before it lands and the picture freezes until the finger stops. Positions asked for while a seek runs wait, and
 *  only the last one is used when it finishes (call `seeked` from the video's onSeeked). */
export function seeker() {
  let want: number | null = null;
  return {
    to(v: Seekable, t: number) { if (v.seeking) want = t; else v.currentTime = t; },
    seeked(v: Seekable) { if (want !== null) { v.currentTime = want; want = null; } },
  };
}
