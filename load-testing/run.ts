// Sends requests at a fixed rate to the load-test server and reports how it
// kept up:
//   npm run load:run -- --scenario me --rate 2000 --duration 30
// Start the server first with "npm run load:start". Results are also saved
// to load-testing/results/ so runs can be compared.
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import autocannon from "autocannon";
import { SignJWT } from "jose";
import {
  createRandom,
  emailFor,
  LOAD_PASSWORD,
  loadEnv,
  uuidFor,
} from "./shared.js";

type Request = {
  method: "GET" | "POST";
  path: string;
  headers?: Record<string, string>;
  body?: string;
};

type Scenario = {
  description: string;
  next(): Request;
};

const { values } = parseArgs({
  options: {
    scenario: { type: "string", default: "me" },
    // Requests per second across all connections.
    rate: { type: "string", default: "2000" },
    duration: { type: "string", default: "30" },
    // Requests in flight at once. Must be high enough to reach the rate:
    // rate = connections / average response time.
    connections: { type: "string", default: "200" },
    // Must match the count used for load:seed.
    users: { type: "string", default: "5000000" },
    url: { type: "string" },
  },
});

const env = loadEnv();
const baseUrl = values.url ?? `http://localhost:${env.PORT ?? "3100"}`;
const rate = Number(values.rate);
const duration = Number(values.duration);
const connections = Number(values.connections);
const userCount = Number(values.users);

// Users the test acts as. Real traffic comes from many different users, so
// caches and indexes see a realistic spread instead of one hot user.
const TOKEN_POOL_SIZE = 5_000;

const random = createRandom(Date.now());
const pick = <T>(items: readonly T[]): T =>
  items[Math.floor(random.next() * items.length)]!;
const randomUser = (): number => Math.floor(random.next() * userCount);

const key = new TextEncoder().encode(env.JWT_SECRET);

// Signs access tokens the way the API does, so the test doesn't have to log
// in thousands of users first. Login is deliberately slow (argon2) and has
// its own scenario.
const signToken = (userIndex: number): Promise<string> =>
  new SignJWT({ role: "user" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(uuidFor("user", userIndex))
    .setIssuer("nodejs-app-fena")
    .setAudience("nodejs-app-fena-api")
    .setIssuedAt()
    .setExpirationTime("2h")
    .sign(key);

const users = (
  await Promise.all(
    Array.from({ length: TOKEN_POOL_SIZE }, () => signToken(randomUser())),
  )
).map((token) => ({ authorization: `Bearer ${token}` }));

const scenarios: Record<string, Scenario> = {
  me: {
    description:
      "The signed-in user for random users: an authenticated database read",
    next: () => ({
      method: "GET",
      path: "/api/v1/auth/me",
      headers: pick(users),
    }),
  },
  login: {
    description:
      "Log in as random users (argon2 is slow on purpose: use a low rate)",
    next: () => ({
      method: "POST",
      path: "/api/v1/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: emailFor(randomUser()),
        password: LOAD_PASSWORD,
      }),
    }),
  },
};

const scenario = scenarios[values.scenario];

if (!scenario) {
  console.error(
    `Unknown scenario "${values.scenario}". Choose one of: ${Object.keys(scenarios).join(", ")}`,
  );
  process.exit(1);
}

console.log(
  `${values.scenario}: ${scenario.description}\n` +
    `${rate} requests/s for ${duration}s, ${connections} connections, against ${baseUrl}\n`,
);

// autocannon supports warmup, but its type definitions don't list it yet.
type Options = autocannon.Options & {
  warmup: { connections: number; duration: number };
};

const options: Options = {
  url: baseUrl,
  connections,
  duration,
  overallRate: rate,
  // Gives the server a few seconds to warm up before measuring.
  warmup: { connections, duration: 5 },
  requests: [
    {
      setupRequest: (request) => ({ ...request, ...scenario.next() }),
    },
  ],
};

const result = await autocannon(options);

const statusCounts = Object.entries(result.statusCodeStats ?? {})
  .map(([status, stats]) => `${status}: ${stats.count}`)
  .join(", ");

const summary = {
  scenario: values.scenario,
  targetRate: rate,
  achievedRate: Math.round(result.requests.average),
  latencyMs: {
    p50: result.latency.p50,
    p90: result.latency.p90,
    p99: result.latency.p99,
    max: result.latency.max,
  },
  totalRequests: result.requests.total,
  non2xx: result.non2xx,
  errors: result.errors,
  timeouts: result.timeouts,
};

console.log(`Achieved:  ${summary.achievedRate} requests/s (target ${rate})`);
console.log(
  `Latency:   p50 ${summary.latencyMs.p50} ms, p90 ${summary.latencyMs.p90} ms, p99 ${summary.latencyMs.p99} ms, max ${summary.latencyMs.max} ms`,
);
console.log(`Responses: ${statusCounts || "none"}`);
console.log(
  `Failures:  ${summary.non2xx} non-2xx, ${summary.errors} errors, ${summary.timeouts} timeouts`,
);

mkdirSync("load-testing/results", { recursive: true });
const file = `load-testing/results/${new Date().toISOString().replace(/[:.]/g, "-")}-${values.scenario}.json`;
writeFileSync(file, JSON.stringify({ ...summary, raw: result }, null, 2));
console.log(`\nSaved to ${file}`);
