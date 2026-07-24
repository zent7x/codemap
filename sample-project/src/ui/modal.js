import { qs } from "../util/dom.js";
import { Button } from "./button.js";
export function Modal(title, body){
  const wrap = document.createElement("div");
  wrap.className = "modal";
  wrap.append(Button("close", () => wrap.remove()));
  return wrap;
}
