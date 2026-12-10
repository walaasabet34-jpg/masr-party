// R-04: per-room send coalescing. The first change after a quiet spell is sent at once (leading edge);
// changes inside the next minMs are folded into a single send at the end of the window. The caller's
// `send(room)` builds the snapshot at send time. minMs = 0 sends on every change (old behaviour).
export function createPushScheduler({ minMs, send, isLive = () => true, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  const state = new WeakMap(); // room -> { last, timer }
  const st = (room) => {
    let s = state.get(room);
    if (!s) state.set(room, (s = { last: -Infinity, timer: null }));
    return s;
  };
  function flush(room) {
    const s = st(room);
    if (s.timer) clearTimer(s.timer);
    s.timer = null;
    s.last = now();
    send(room);
  }
  return {
    flush,
    schedule(room) {
      if (!minMs) return flush(room);
      const s = st(room);
      if (s.timer) return; // a send is already coming and will carry this change
      const wait = s.last + minMs - now();
      if (wait <= 0) return flush(room);
      s.timer = setTimer(() => {
        s.timer = null;
        if (isLive(room)) flush(room);
      }, wait);
    },
    cancel(room) {
      const s = state.get(room);
      if (s?.timer) clearTimer(s.timer);
      if (s) s.timer = null;
    },
    pending: (room) => !!state.get(room)?.timer,
  };
}
