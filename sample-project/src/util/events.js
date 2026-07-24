export function makeEmitter(){
  const map = {};
  return {
    on(ev, cb){ (map[ev] ||= []).push(cb); },
    emit(ev, data){ (map[ev] || []).forEach(cb => cb(data)); },
  };
}
export const emitter = makeEmitter();
