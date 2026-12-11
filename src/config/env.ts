import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  PORT: z.coerce.number().int().positive().default(4000),

  DATABASE_URL: z
    .string()
    .refine(
      (value) =>
        value.startsWith("postgres://") || value.startsWith("postgresql://"),
      "DATABASE_URL must be a PostgreSQL connection string",
    ),
  // Shared by every app copy. The database number at the end (/0, /1, ...)
  // keeps dev, test and load-test data apart.
  REDIS_URL: z
    .string()
    .refine(
      (value) => value.startsWith("redis://") || value.startsWith("rediss://"),
      "REDIS_URL must be a Redis connection string",
    ),

  // Background jobs (BullMQ), run by the worker process. A separate Redis
  // from REDIS_URL: jobs must never be evicted, while rate limit counters
  // (and a cache) may be. Ends in a database number like REDIS_URL.
  QUEUE_REDIS_URL: z
    .string()
    .refine(
      (value) => value.startsWith("redis://") || value.startsWith("rediss://"),
      "QUEUE_REDIS_URL must be a Redis connection string",
    ),

  // Where files written by the app are stored. Every API copy and worker
  // must see the same directory (one shared volume), since any copy may read
  // a file another one wrote.
  STORAGE_DIR: z.string().min(1).default("storage/files"),

  // How long after paying a customer may ask for a refund.
  REFUND_WINDOW_DAYS: z.coerce.number().positive().default(14),
  // How long a placed order waits for payment before it expires.
  ORDER_EXPIRY_MINUTES: z.coerce.number().positive().default(10),

  // Payments one payments worker process carries out at the same time. A
  // payment mostly waits for the provider, so a process can run many.
  PAYMENTS_WORKER_CONCURRENCY: z.coerce.number().int().positive().default(10),

  // The simulated payment provider: the share of charges it declines (0 to
  // 1), and how long it takes to answer. Slow enough for the order's page
  // to show the payment under way.
  PAYMENT_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0.3),
  PAYMENT_MIN_LATENCY_MS: z.coerce.number().int().nonnegative().default(3000),
  PAYMENT_MAX_LATENCY_MS: z.coerce.number().int().nonnegative().default(5000),

  // Emails one emails worker process sends at the same time.
  EMAILS_WORKER_CONCURRENCY: z.coerce.number().int().positive().default(5),

  // The simulated email server: the share of tries it fails (0 to 1), and
  // how long a try takes. A failed try is retried, so emails still go out.
  // Slow enough for the order's page to show the email on its way.
  EMAIL_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0.3),
  EMAIL_MIN_LATENCY_MS: z.coerce.number().int().nonnegative().default(5000),
  EMAIL_MAX_LATENCY_MS: z.coerce.number().int().nonnegative().default(5000),

  // The sender of the emails customers get.
  EMAIL_FROM: z.email().default("orders@example.com"),

  CLIENT_ORIGIN: z.url(),

  TRUST_PROXY_HOPS: z.coerce.number().int().nonnegative().default(0),

  LOG_LEVEL: z
    .enum(["debug", "info", "warn", "error", "silent"])
    .default("info"),

  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),

  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),

  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),

  // Only set to false for local HTTP development in browsers that refuse
  // Secure cookies on localhost (such as Safari).
  COOKIE_SECURE: z.stringbool().default(true),

  // Raised only for load testing, where every request comes from one IP.
  RATE_LIMIT_API_PER_MINUTE: z.coerce.number().int().positive().default(100),

  // Stricter on auth routes to slow down password guessing.
  RATE_LIMIT_AUTH_PER_MINUTE: z.coerce.number().int().positive().default(20),

  // Connections per app process. Keep processes x this below PostgreSQL's
  // max_connections.
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),

  // PostgreSQL cancels any query running longer, so one slow query can't
  // hold a connection and a CPU core indefinitely.
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(5_000),
});

export type Env = z.infer<typeof envSchema>;

export const createEnv = (): Env => {
  const result = envSchema
    .refine((env) => env.PAYMENT_MAX_LATENCY_MS >= env.PAYMENT_MIN_LATENCY_MS, {
      message: "Must not be below PAYMENT_MIN_LATENCY_MS",
      path: ["PAYMENT_MAX_LATENCY_MS"],
    })
    .refine((env) => env.EMAIL_MAX_LATENCY_MS >= env.EMAIL_MIN_LATENCY_MS, {
      message: "Must not be below EMAIL_MIN_LATENCY_MS",
      path: ["EMAIL_MAX_LATENCY_MS"],
    })
    .safeParse(process.env);
  if (!result.success) {
    console.error(
      "Invalid environment variables:",
      z.flattenError(result.error).fieldErrors,
    );

    throw new Error("Invalid environment configuration");
  }

  return result.data;
};
