export const qs = s => document.querySelector(s);
export const on = (el, ev, cb) => el.addEventListener(ev, cb);
export function mount(root, node){ root.replaceChildren(node); }
