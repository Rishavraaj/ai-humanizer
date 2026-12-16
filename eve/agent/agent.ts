import { defineAgent } from "eve";
import { chatgpt } from "eve/models/openai";

export default defineAgent({
  // Served off the local machine's ChatGPT subscription login (via the Codex
  // CLI's app-server) instead of a metered OPENAI_API_KEY. `eve deploy`
  // refuses to ship this model because the login lives on this machine, not
  // in a deployment — this app is built and deployed with its own
  // Dockerfile/fly.toml instead, which carries the login forward on a Fly
  // Volume mounted at CODEX_HOME (see Dockerfile and fly.toml).
  model: chatgpt("gpt-6-luna-fast"),
});
