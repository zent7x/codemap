import { config } from "../config.js";
import { emitter } from "../util/events.js";
export async function request(path){
  emitter.emit("request", path);
  return { ok: true, path: config.api + path };
}
