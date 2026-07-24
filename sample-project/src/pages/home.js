import { createApp } from "../app.js";
import { request } from "../api/client.js";
export function Home(){ return { title: "Home", load: () => request("/feed") }; }
