import { emitter } from "../util/events.js";
const state = { user: null, items: [] };
export const store = {
  get: k => state[k],
  set(k, v){ state[k] = v; emitter.emit("change", { k, v }); },
  on: emitter.on,
};
