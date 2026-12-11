// Takes the simulated payment provider or email server down, or brings it
// back, while the app runs, to see what happens during an outage:
//   npm run outage                            which are down
//   npm run outage -- <payments|emails> on    take it down
//   npm run outage -- <payments|emails> off   bring it back
//   node dist/scripts/outage.js ...           (built / Docker)
// While it is down every try fails, and the job goes to the dead-letter
// queue after its retries. Once it is back, the redrive job sends it again
// within a minute.
import { createConfig } from "../config/config.js";
import { createEnv } from "../config/env.js";
import { createLogger } from "../infrastructure/createLogger.js";
import { createRedis } from "../infrastructure/redis/redis.js";
import {
  createSimulatedOutages,
  isOutageService,
  OUTAGE_SERVICES,
} from "../shared/simulation/simulatedOutages.js";

const [service, state] = process.argv.slice(2);
const usage = `Usage: npm run outage -- [<${OUTAGE_SERVICES.join("|")}> <on|off>]`;

if (
  service !== undefined &&
  (!isOutageService(service) || (state !== "on" && state !== "off"))
) {
  console.error(usage);

  process.exit(1);
}

const config = createConfig(createEnv());
const redis = createRedis(config.redis, createLogger(config.logging));
const outages = createSimulatedOutages({ redis });

try {
  await redis.connect();

  if (isOutageService(service)) {
    await outages.set(service, state === "on");
  }

  for (const name of OUTAGE_SERVICES) {
    const down = await outages.isDown(name);

    console.log(`${name}: ${down ? "down" : "up"}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);

  process.exitCode = 1;
} finally {
  await redis.close();
}
