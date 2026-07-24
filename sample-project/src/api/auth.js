import { request } from "./client.js";
export async function login(user, pass){
  const r = await request("/login");
  return r.ok ? { user } : null;
}
