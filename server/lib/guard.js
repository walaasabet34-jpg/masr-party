// Per-room fault isolation (ST-01): an error while ticking, observing or pushing one room must
// never take down the process (which would wipe every room in memory). Errors are logged; a room
// that keeps failing is closed on its own after a few consecutive errors.
export const MAX_ROOM_ERRORS = 3;

export function createRoomGuard({ log = () => {}, onGiveUp = () => {} } = {}) {
  const fails = new WeakMap();
  return function guard(room, label, fn) {
    try {
      const out = fn();
      if (fails.get(room)) fails.set(room, 0);
      return out;
    } catch (e) {
      const n = (fails.get(room) ?? 0) + 1;
      fails.set(room, n);
      log(label, room, e, n);
      if (n >= MAX_ROOM_ERRORS) {
        fails.set(room, 0);
        try {
          onGiveUp(room, label, e);
        } catch (e2) {
          log('giveup', room, e2, n);
        }
      }
      return undefined;
    }
  };
}
