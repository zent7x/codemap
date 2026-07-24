import { on } from "../util/dom.js";
export function Button(label, cb){
  const b = document.createElement("button");
  b.textContent = label; on(b, "click", cb);
  return b;
}
