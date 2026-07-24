import { createApp } from "./app.js";
import { config } from "./config.js";
const app = createApp(config);
app.mount("#root");
