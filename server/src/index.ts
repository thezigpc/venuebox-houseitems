import { createServer } from "node:http";
import { log } from "@bargames/gamekit/server";
import { DEFAULT_NAME } from "@houseitems/shared";
import { createApp } from "./app.js";
import { makeBarGames } from "./bargames.js";
import { ADMIN_PASSWORD, CLIENT_DIST_PATH, DATA_DIR, GAME_NAME, PORT } from "./config.js";

const bg = makeBarGames({ defaultName: GAME_NAME || DEFAULT_NAME });
const houseItems = await createApp({
  dataDir: DATA_DIR,
  bg,
  adminPassword: ADMIN_PASSWORD,
  gameName: GAME_NAME,
  clientDist: CLIENT_DIST_PATH,
});

const server = createServer(houseItems.app);
server.listen(PORT, () => log.info("boot", "listening", { port: PORT, dataDir: DATA_DIR, box: bg.connected }));

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info("boot", "shutting down", { signal });
  houseItems.close();
  void Promise.all([houseItems.flush(), bg.flush()]).finally(() => {
    server.close(() => process.exit(0));
    // The desk iPad holds keep-alive connections open; don't wait on it.
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
