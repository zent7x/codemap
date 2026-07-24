import { Button } from "./ui/button.js";
import { Modal } from "./ui/modal.js";
import { store } from "./store/state.js";
import { qs, mount } from "./util/dom.js";
export function createApp(config){
  let count = 0;
  function render(){ /* build ui */ return count; }
  return { mount(sel){ mount(qs(sel), render()); }, store, config };
}
