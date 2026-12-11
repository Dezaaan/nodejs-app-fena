// Creates .env.production from .env.production.example the first time
// npm run production:up runs, with a random JWT_SECRET. Leaves an existing
// file as it is.
import { randomBytes } from "node:crypto";
import process from "node:process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const file = ".env.production";

if (!existsSync(file)) {
  copyFileSync(".env.production.example", file);
  const secret = randomBytes(48).toString("base64url");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      /^JWT_SECRET=$/m,
      `JWT_SECRET=${secret}`,
    ),
  );
  process.stdout.write(`Created ${file} with a random JWT_SECRET.\n`);
}
