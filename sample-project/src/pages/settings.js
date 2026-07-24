import { store } from "../store/state.js";
import { Modal } from "../ui/modal.js";
export function Settings(){ return Modal("Settings", store.get("user")); }
