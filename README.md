# nodejs-app-fena

A REST API built with Node.js, TypeScript, Express 5 and PostgreSQL.

The API is served under `/api/v1`. It comes with accounts, sessions and roles, Redis-backed rate limits, a background job worker, file storage, load testing and a scaled Docker setup. Features are added under `src/features/`.

## Requirements

- Node.js 22.13 or newer
- Docker, for the local PostgreSQL and Redis

## Getting started

The shop is two repositories: this backend and the frontend, [react-app-fena](https://github.com/Dezaaan/react-app-fena). Clone them side by side, so the backend finds the frontend at `../react-app-fena` (or set `FRONTEND_DIR` to its folder):

```bash
git clone https://github.com/Dezaaan/nodejs-app-fena.git
git clone https://github.com/Dezaaan/react-app-fena.git

cd react-app-fena && npm install && cd ..
cd nodejs-app-fena && npm install
cp .env.example .env   # then set JWT_SECRET to a random value
npm run dev
```

Then open **http://localhost:5173**. Use `localhost`, not `127.0.0.1`: the login cookie is only sent to the site it came from.

`npm run dev` starts the whole shop for development in one terminal:

1. PostgreSQL, both Redis instances and Adminer in Docker, waiting until they accept connections.
2. Any new migrations, then the initial customers, discount coupons and products (`npm run db:seed`, from [src/scripts/seed/seedData.ts](src/scripts/seed/seedData.ts); rows that already exist are kept).
3. One API, one payments worker, one emails worker, one maintenance worker and the frontend's dev server, each reloading when its code changes. Their logs are prefixed `[api]`, `[payments]`, `[emails]`, `[maintenance]` and `[web]`. The API listens on the `PORT` set in `.env` (3000), and the frontend on 5173, forwarding `/api` to the API.

`npm run dev:backend` does the same without the frontend, for working on the API alone. To run the shop as in production, with several copies of the API and the workers, see [Production-like environment](#production-like-environment).

Stopping them with Ctrl+C leaves the containers running, so the next start is quick. `npm run services:down` stops them; the database is kept.

The containers use the same ports as other projects built from this setup (5432, 6379, 6380, 8080). Stop the other project's containers before starting these.

Docker must work without `sudo`: your user needs to be in the `docker` group, and `DOCKER_HOST` must not point at a socket that isn't running.

To browse the database, open http://localhost:8080. Log in as `postgres` / `postgres` with the system set to PostgreSQL, the server set to `postgres` and the database set to `nodejs_app_fena`.

## API

| Method | Path                                    | Description                                       |
| ------ | --------------------------------------- | ------------------------------------------------- |
| `GET`  | `/health`                               | The process is running                            |
| `GET`  | `/ready`                                | The database is reachable (and whether Redis is)  |
| `POST` | `/api/v1/auth/register`                 | Create an account and start a session             |
| `POST` | `/api/v1/auth/login`                    | Start a session                                   |
| `POST` | `/api/v1/auth/refresh`                  | Get a new access token                            |
| `POST` | `/api/v1/auth/logout`                   | End the current session                           |
| `GET`  | `/api/v1/auth/me`                       | Get the logged-in user                            |
| `GET`  | `/api/v1/products`                      | A page of the catalogue                           |
| `POST` | `/api/v1/orders/customer`               | Find the customer by email, with their coupons    |
| `POST` | `/api/v1/orders/quote`                  | Price an order for review, without placing it     |
| `POST` | `/api/v1/orders`                        | Place an order and ask for its payment            |
| `GET`  | `/api/v1/orders`                        | A page of every customer's orders                 |
| `GET`  | `/api/v1/orders/:id`                    | Get an order, with its payment attempts           |
| `POST` | `/api/v1/orders/:id/payments`           | Pay again for an order whose payment was declined |
| `POST` | `/api/v1/orders/:id/refunds`            | Ask for a refund of a paid order                  |
| `GET`  | `/api/v1/orders/:id/confirmation-email` | The order's confirmation email, as sent           |
| `GET`  | `/api/v1/orders/:id/refund-email`       | The order's refund email, as sent                 |

Errors are returned as JSON:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Route GET /api/v1/unknown not found"
  }
}
```

Some errors add `details`, such as which products are out of stock.

## Authentication

Sessions use two tokens:

| Token         | Lifetime   | Where it lives                                                                   |
| ------------- | ---------- | -------------------------------------------------------------------------------- |
| Access token  | 15 minutes | Response body. Keep it in memory and send it as `Authorization: Bearer <token>`. |
| Refresh token | 30 days    | `httpOnly`, `Secure`, `SameSite=Strict` cookie, sent only to `/api/v1/auth`.     |

Register, login and refresh return `{ user, permissions, accessToken, accessTokenExpiresIn }` and set the refresh token cookie. `GET /me` returns `{ user, permissions }`.

Each refresh replaces the refresh token with a new one. If an old refresh token is used again, the token was probably copied, so the whole session is ended. Logout ends only the current session.

The app deletes expired refresh tokens when it starts and then every hour. Used and logged-out tokens are kept until they expire, because they're needed to detect a copied token.

Protect a feature's routes with `auth.requireAuth` in [src/routes/createRoutes.ts](src/routes/createRoutes.ts).

### Using it from a frontend

- Call `POST /api/v1/auth/refresh` on page load to get an access token, since memory is cleared on reload. A 401 means the user is logged out.
- Send auth requests with `credentials: "include"` so the browser sends and stores the cookie.
- When an access token expires (401), call refresh once and retry the request.
- Open the frontend and API with the same hostname. `localhost` and `127.0.0.1` are different sites, and the cookie won't be sent between them.
- In production, serve the frontend and API from the same parent domain, for example `app.example.com` and `api.example.com`. On unrelated domains, browsers treat the cookie as third-party and may block it.

Auth routes reject requests whose `Origin` header doesn't match `CLIENT_ORIGIN`, and are limited to 20 requests per minute per IP.

### Roles and permissions

Each user has one role, `user` or `viewer`. The backend maps roles to permissions in [src/shared/auth/permissions.ts](src/shared/auth/permissions.ts) and checks them on every request with `requirePermission()`. A missing permission returns 403 `FORBIDDEN`.

Both roles have `orders.view`. No route checks it while the orders list is public. When adding a feature, list its permissions there (for example `reports.view` and `reports.edit`), give them to the roles that may use them, and guard its routes with `requirePermission("reports.edit")`.

New accounts get `user`. Roles can't be changed through the API, only with this command:

```bash
npm run user:set-role -- ana@example.com viewer
```

The role is stored in the access token, so a change takes effect at the user's next refresh, within 15 minutes.

The frontend should use `permissions` only to show or hide actions. Check permissions, not role names, so new roles don't need frontend changes.

## Orders

Customers order without logging in (customer authentication is outside this project's scope), so the orders routes are public like the catalogue. The list of every order is public too: the assessment has no login. The customer is the one whose email is in the request:

```json
{
  "email": "oliver.bennett@example.com",
  "items": [{ "productId": "prod_001", "quantity": 1 }],
  "couponCode": "WELCOME10"
}
```

`POST /orders/customer` (`{ "email": ... }`) checks the email before checkout and lists the customer's coupon codes to choose from. It doesn't say which are expired or used: the quote answers that, with the error code below. `POST /orders/quote` prices this without placing it, so the customer can review it first. `POST /orders` checks everything again and places it. Both answer with the items, discount, VAT and total, all in minor units of the customer's currency. Placing it also asks for its payment, which is taken in the background (see [Payments](#payments)): the order comes back at once with `status: "pending"` and `paymentStatus: "processing"`, and waits 10 minutes (`expiresAt`; `ORDER_EXPIRY_MINUTES`) to be paid.

Each reason an order can't be placed has its own error code:

| Status | Code                           | When                                                      |
| ------ | ------------------------------ | --------------------------------------------------------- |
| 404    | `CUSTOMER_NOT_FOUND`           | No customer has this email                                |
| 422    | `PRODUCT_NOT_FOUND`            | A product no longer exists (`details.productIds`)         |
| 422    | `PRODUCT_NOT_SOLD_IN_CURRENCY` | A product has no price in the customer's currency         |
| 409    | `INSUFFICIENT_STOCK`           | Not enough stock (`details.products`, with how many left) |
| 422    | `COUPON_NOT_FOUND`             | The customer has no coupon with this code                 |
| 422    | `COUPON_EXPIRED`               | The coupon has expired                                    |
| 409    | `COUPON_ALREADY_USED`          | Another order used the coupon                             |
| 422    | `COUPON_NOT_APPLICABLE`        | The coupon is for a category the order doesn't have       |

Placing an order takes the stock and uses up the coupon in one transaction, with the product and coupon rows locked, so two orders can't both take the last unit or the same coupon. Send an `Idempotency-Key` header (a UUID per attempt): repeating the request with the same key returns the first order (`200`, `Idempotent-Replayed: true`) instead of placing another.

`GET /orders` lists orders newest first, without their items: each has its customer's email, how many units it holds, the coupon code, discount, total and its order and payment statuses. `?page` and `?pageSize` (up to 100) page it, with a total; `?customer` matches part of the email, in any case; `?status` and `?paymentStatus` keep one status each. `GET /orders/:id` has the items, the payment attempts and the confirmation email's status (see [Emails](#emails)).

### Business assumptions

The requirements leave these open; each is a choice to confirm with the product manager.

- **Currency and VAT**: the order is in the customer's `orderCurrency`, even when it differs from the delivery country's (Sean delivers to Ireland and pays in GBP). VAT is the delivery country's standard rate: 20% for GB, 23% for IE.
- **Discounts come before VAT**: VAT is charged on the discounted price, as for an ordinary discount in the UK and Ireland.
- **Rounding**: each line's discount and VAT are rounded half up to a whole penny or cent, and the totals are the sums of the lines, so they always match what the customer sees.
- **Coupons**: one per order, as the brief asks for "an eligible discount coupon". Allowing several would need rules the brief doesn't give: whether percentages add up or apply one after another, which coupons combine, and a cap on the total discount. A coupon belongs to one customer, and a code only another customer holds answers `COUPON_NOT_FOUND`, so codes can't be discovered. Codes match regardless of case. A category coupon discounts only that category and is refused when the order has none of it. A coupon can be used once.
- **Stock is taken when the order is placed**, not when it is paid, so nobody can pay for an item that has run out. Products that may be sold out of stock go below 0.
- **Limits**: at most 99 of one product and 100 different products per order. Each product appears once; the quantity says how many.
- **Customer order counts**: a customer's `completedOrdersCount` goes up by one when an order of theirs is paid, and down by one when it is refunded, in the same transaction. The counts came from the existing system, so they are kept as stored numbers rather than counted from the orders table.
- **The confirmation email** goes to the customer's email as it is when the email is sent. It lists what the order's page shows: the items, the discount, VAT and the total paid. Times are in UTC, since the customer's time zone isn't known.
- **Refunds**: the customer asks for one from the order's page, without logging in, like placing the order. It is for the whole order, once, within 14 days of payment (`REFUND_WINDOW_DAYS`). The stock isn't given back: the goods may have been sent, and would come back through a returns process this project doesn't have. The coupon stays used.
- **Prices are copied into the order**, with names and the VAT rate, so it reads the same after the catalogue changes. The customer's email and the coupon's terms are not copied: they are read from the customer and the coupon, which orders can't change (coupons are never edited). The order's coupon must be one its customer holds.

### Known limitations

- Placing an order doesn't need a login, so anyone can check whether an email belongs to a customer. Only the API-wide rate limit slows this down; a real deployment needs customer authentication or a verification email.
- Anyone with an order's id can read it. The id is a random UUID.
- An email is sent at least once. If a worker stops after the email server took the email but before it is marked `sent`, the email is sent again. The simulated server keeps one copy per email id; a real one would need to drop repeats of the same `Message-ID`.

## Payments

Placing an order and paying for it are one click for the customer ("Place and Pay"), but two steps here. The API saves the order and answers at once; a payments worker, a separate process, takes the money. A slow or unreachable payment provider never holds up a request, and payments scale apart from the API.

1. `POST /orders` saves the order with a **payment attempt**: a row in `payment_attempts` for a charge of the total, `requested`. Both are written in one transaction, so an order is never placed without its payment being asked for. That row is the outbox for the payments queue.
2. Once committed, the API adds the attempt to the `payments` queue, with the attempt's id as the job id. If the queue can't be reached, the order is still placed, and the outbox relay will queue the attempt from its row.
3. A payments worker claims the attempt (`processing`) and asks the provider to charge, with the attempt's id as the **idempotency key**.
4. The answer and the order's new status are saved in one transaction:
   - charged: the attempt is `succeeded`; the order is `completed`, `paid`; its customer's completed orders count goes up, and its confirmation email is saved (see [Emails](#emails));
   - declined: the attempt is `failed`, with the reason; the order stays `pending`, its payment `failed`.

`GET /orders/:id` lists the order's attempts under `payments`, with why a declined one failed, so the order's page can follow the payment by asking again every few seconds.

A declined payment is an answer, so it is never retried by itself. The customer pays again with `POST /orders/:id/payments`: a new attempt, saved and queued like the first, answered with `202` and the order. The order is locked meanwhile, so two retries at once charge once. It answers `409` when there is nothing to pay:

| Code                  | When                                                                 |
| --------------------- | -------------------------------------------------------------------- |
| `ORDER_ALREADY_PAID`  | The order has been paid                                              |
| `ORDER_EXPIRED`       | The order's 10 minutes are up, even if the expiry job hasn't run yet |
| `PAYMENT_IN_PROGRESS` | An attempt is still waiting for the provider's answer                |

An order a coupon makes free (total 0) is paid as soon as it is placed, with nothing to charge.

**When something fails:**

- Every step happens once, whatever runs twice. The job id is the attempt's id, so the same attempt is queued once. The provider charges once per idempotency key. The worker records an answer only for an attempt still `processing`, and changes only an order still waiting for that payment. A worker that dies mid-job is replaced, and the job runs again safely.
- A provider that gives no answer (down, timed out) is asked again with the same key, 5 tries over about 30 seconds. Then the attempt is marked `dead`, with the last error, and the job goes to the `payments-dead-letter` queue. The order's payment stays `processing`: the provider may have charged. The redrive job sends it again once the provider is back.
- A charge that arrives after the order expired leaves the order `abandoned`, and the money is given back (see [Refunds](#refunds)).

The provider is simulated ([src/features/payments/simulatedPaymentProvider.ts](src/features/payments/simulatedPaymentProvider.ts)), behind the `PaymentProvider` type a real one would implement. It answers after 3 to 5 seconds, slow enough for the order's page to show the payment under way, and declines 30% of charges (`PAYMENT_FAILURE_RATE`), with a reason such as "Insufficient funds". The answer is worked out from the idempotency key, so asking again with the same key gives the same answer from any worker.

## Refunds

A customer can ask for their money back from the order's page, within 14 days of payment. `GET /orders/:id` has `refundableUntil` while a refund can be asked for, and `null` otherwise, so the page knows whether to offer it.

1. `POST /orders/:id/refunds` locks the order, saves a **refund attempt** (a row in `payment_attempts`, `kind: "refund"`, for the amount charged) and sets the payment to `refund_pending`, in one transaction. The order stays `completed`.
2. Once committed, the API adds the attempt to the `payments` queue and answers `202` with the order, the same way as a charge.
3. The payments worker asks the provider to refund the charge, with the refund attempt's id as the idempotency key.
4. In one transaction, the attempt is `succeeded`, the payment `refunded`, the customer's completed orders count goes down by one, and a refund confirmation email is saved, then sent like the order confirmation (see [Emails](#emails)).

It answers `409` when the order can't be refunded:

| Code                     | When                                                        |
| ------------------------ | ----------------------------------------------------------- |
| `ORDER_NOT_PAID`         | The order hasn't been paid                                  |
| `NOTHING_TO_REFUND`      | The order was free (a coupon made its total 0)              |
| `REFUND_IN_PROGRESS`     | A refund was asked for and is waiting for the provider      |
| `ORDER_ALREADY_REFUNDED` | The order has been refunded                                 |
| `REFUND_WINDOW_CLOSED`   | More than 14 days since payment (`details.refundableUntil`) |

A provider that gives no answer is asked again like a charge, and a refund that fails every try goes to the `payments-dead-letter` queue, with the order still `refund_pending`.

**A charge that arrives too late** is refunded by itself. When the provider was down, a charge may go through only after the order's 10 minutes were up and the order was `abandoned`. The worker then saves the charge with a refund attempt in one transaction, sets the payment to `refund_pending` and queues the refund. The order stays `abandoned`, and its customer's completed orders count doesn't change.

The simulated provider always accepts a refund, after the same 3 to 5 seconds as a charge.

## Emails

Once an order is paid, the customer gets a confirmation email with the order's details. Sending it never holds up the payment, and a failure to send never changes the payment or the order:

1. The transaction that marks the order paid also saves its confirmation in `email_notifications`, `pending`. That row is the outbox for the emails queue, so a paid order always has its email asked for.
2. Once committed, the payments worker (or the API, for an order a coupon makes free) adds the email to the `emails` queue, with the email's id as the job id. If the queue can't be reached, the payment stands, and the outbox relay will queue the email from its row.
3. An emails worker, a separate process, claims the email (`sending`), reads the order and sends it. It is then `sent`, with `sent_at`.

The email server failing is temporary, so the job tries again, 5 times over about a minute, keeping the last error on the row. Then the email is marked `dead` and its job goes to the `emails-dead-letter` queue, for the redrive job to send again once the server is back. Only the email's row changes: the order stays paid.

`GET /orders/:id` has `confirmationEmail`: its `status` (`pending`, `sending`, `sent` or `dead`) and `sentAt`, or `null` before the order is paid, so the order's page can show when it has gone out. A refunded order also has `refundEmail`, sent the same way once the refund is done.

`GET /orders/:id/confirmation-email` answers with the email as the customer received it (`from`, `to`, `subject`, `sentAt` and its `text`), so the order's page can open it. It is read back from the simulated server's file, so it shows exactly what was sent; with a real email service, which keeps no copy for the app, this endpoint would go. `GET /orders/:id/refund-email` does the same for the refund email. Both answer `404` `EMAIL_NOT_SENT` until the email is sent, and `ORDER_NOT_FOUND` for an unknown order.

The email server is simulated ([src/features/emails/simulatedEmailSender.ts](src/features/emails/simulatedEmailSender.ts)), behind the `EmailSender` type a real one would implement. It takes 5 seconds a try, slow enough for the order's page to show the email on its way, and fails 30% of tries at random (`EMAIL_FAILURE_RATE`), so retries can be seen in the logs. Instead of delivering, it writes each email to `STORAGE_DIR` as `email-<id>.eml`, which any email client opens. The sender is `EMAIL_FROM` (default `orders@example.com`).

## Maintenance jobs

Some work has to happen whether or not anyone is using the shop. A maintenance worker ([src/features/maintenance/](src/features/maintenance/), `node dist/worker.js maintenance`) runs it on a timer. Each task has a schedule that BullMQ keeps in Redis. It adds one job per tick to the `maintenance` queue, and one worker runs it, however many copies run. A run that fails isn't retried, as the next one does the same work. Every task is safe to run twice at once: rows are taken with `FOR UPDATE SKIP LOCKED`, so two runs never handle the same row.

| Task               | Every | What it does                                                                   |
| ------------------ | ----- | ------------------------------------------------------------------------------ |
| `expire-orders`    | 30 s  | Abandons orders not paid in time, giving back their stock and coupon           |
| `outbox-relay`     | 30 s  | Queues again the payments and emails whose job was never added, or was lost    |
| `redrive-payments` | 1 min | Once the payment provider's health check passes, sends the dead payments again |
| `redrive-emails`   | 1 min | Once the email server's health check passes, sends the dead emails again       |

**Expiring orders.** An order still `pending` after its `expiresAt` (`ORDER_EXPIRY_MINUTES`, default 10) becomes `abandoned`, its payment `expired`. The same transaction puts its units back in stock, frees its coupon for another order and adds one to its customer's abandoned orders, so an order expires within 30 seconds of its time. An order whose payment is `processing` gets 2 more minutes, as the provider's answer may be on its way. After that it expires anyway, and a charge that still goes through finds the order no longer waiting for it (to be refunded). A payment answered at the same moment as the expiry waits for the order's lock, so the order ends up either paid or abandoned, never both.

**Outbox relay.** A payment attempt still `requested` or `processing`, or an email still `pending` or `sending`, that hasn't changed for 2 minutes has lost its job: the queue was down when the API or the payments worker tried to add it, or the queue Redis lost its data. A live job marks its row on every try, and the longest wait between tries is 40 seconds, so a row with a job still running is never that old. The relay adds the job again, with the row's id as the job id, so it does nothing if the job is there after all.

**Redrive.** A job that failed every try is marked `dead` on its row and goes to its dead-letter queue (see [Payments](#payments) and [Emails](#emails)). While the service's health check fails, dead rows wait, and a warning says how many. Once it passes, each row goes back to `requested` or `pending`, counting the redrive, its job is added again and its dead letter removed. It keeps its id: the provider's idempotency key, or the email's `Message-ID`, so a charge or an email that did go through isn't repeated. After 5 redrives a row stays dead, and each run logs an error until a person looks at it.

### Trying an outage

The simulated provider and email server can be taken down while everything runs. The switch is kept in Redis, so there's nothing to restart:

```bash
npm run outage -- payments on    # the provider stops answering
npm run outage -- payments off   # it is back
npm run outage -- emails on      # the email server takes no email
npm run outage                   # which are down
```

With payments down, an order's payment is tried 5 times over about 30 seconds, then dies, and the order's page says it is taking longer than usual. Within a minute of `payments off`, the redrive sends it again and the order is paid. To watch expiry without waiting 10 minutes, set `ORDER_EXPIRY_MINUTES=1` and restart.

## Background jobs

Work that can wait, such as taking a payment, runs in workers ([src/worker.ts](src/worker.ts)), separate processes, so it never slows down requests. Each queue has its own consumer, and a worker process runs the queues named when it starts (`node dist/worker.js payments`; with none, every queue), so each queue's workers scale on their own. Jobs are kept in BullMQ on their own Redis:

1. A feature creates its queue with `createJobQueue()` from [src/infrastructure/queue/jobQueue.ts](src/infrastructure/queue/jobQueue.ts). The API adds jobs to it and answers at once.
2. `src/worker.ts` starts a worker for the queue with `startJobWorker()`, which runs the feature's processing function.
3. A failed job is retried as its job options say. If a worker dies mid-job, another worker picks the job up within about a minute and runs it again from the start.
4. A job that fails its last retry goes to the dead-letter queue passed as `deadLetter`, if any: a queue nobody consumes, where failed jobs wait to be looked at or sent again. Its `onDead` first records the failure where it can't be lost (the job's database row). A job that retrying can't help throws `PermanentJobError` and goes there at once.
5. A job that must run on a timer is set up with `schedule(id, everyMs, data)`. The schedule lives in Redis, and each run goes to one worker, however many there are. The maintenance worker runs its tasks this way (see [Maintenance jobs](#maintenance-jobs)).

A job id is added once while that job exists. Queues whose jobs may be added again (sent again from a dead-letter queue, or queued again from an outbox) remove jobs when they finish (`removeOnComplete`, `removeOnFail`), and the database row keeps the record.

Files the app writes go through the `FileStorage` type in [src/infrastructure/storage/fileStorage.ts](src/infrastructure/storage/fileStorage.ts). The local implementation writes to `STORAGE_DIR`, streaming the data so memory stays flat, and a file appears only once it is complete. Every API copy and worker must share that directory. On several machines, replace `createLocalFileStorage` with an S3 implementation of the same type.

## Configuration

| Variable                        | Required | Default         | Description                                                                  |
| ------------------------------- | -------- | --------------- | ---------------------------------------------------------------------------- |
| `DATABASE_URL`                  | Yes      |                 | PostgreSQL connection string                                                 |
| `REDIS_URL`                     | Yes      |                 | Redis connection string, ending in a database number such as `/0`            |
| `QUEUE_REDIS_URL`               | Yes      |                 | Redis for background jobs (a separate instance), ending in a database number |
| `STORAGE_DIR`                   | No       | `storage/files` | Where files written by the app are stored; shared by every copy and worker   |
| `ORDER_EXPIRY_MINUTES`          | No       | `10`            | How long a placed order waits for payment before it expires                  |
| `PAYMENTS_WORKER_CONCURRENCY`   | No       | `10`            | Payments one payments worker process carries out at the same time            |
| `PAYMENT_FAILURE_RATE`          | No       | `0.3`           | Share of charges the simulated provider declines, from 0 to 1                |
| `PAYMENT_MIN_LATENCY_MS`        | No       | `3000`          | Shortest time the simulated provider takes to answer                         |
| `PAYMENT_MAX_LATENCY_MS`        | No       | `5000`          | Longest time the simulated provider takes to answer                          |
| `EMAILS_WORKER_CONCURRENCY`     | No       | `5`             | Emails one emails worker process sends at the same time                      |
| `EMAIL_FAILURE_RATE`            | No       | `0.3`           | Share of tries the simulated email server fails, from 0 to 1                 |
| `EMAIL_MIN_LATENCY_MS`          | No       | `5000`          | Shortest time a try of the simulated email server takes                      |
| `EMAIL_MAX_LATENCY_MS`          | No       | `5000`          | Longest time a try of the simulated email server takes                       |
| `EMAIL_FROM`                    | No       | see Emails      | Sender of the emails customers get                                           |
| `REFUND_WINDOW_DAYS`            | No       | `14`            | Days after payment a customer can ask for a refund                           |
| `CLIENT_ORIGIN`                 | Yes      |                 | Frontend origin, allowed by CORS and the auth routes                         |
| `JWT_SECRET`                    | Yes      |                 | Access token signing key, at least 32 characters                             |
| `ACCESS_TOKEN_TTL_SECONDS`      | No       | `900`           | Access token lifetime                                                        |
| `REFRESH_TOKEN_TTL_DAYS`        | No       | `30`            | Refresh token lifetime                                                       |
| `COOKIE_SECURE`                 | No       | `true`          | Set to `false` only for local HTTP development in browsers that need it      |
| `NODE_ENV`                      | No       | `development`   | `development`, `test` or `production`                                        |
| `PORT`                          | No       | `4000`          | HTTP port                                                                    |
| `TRUST_PROXY_HOPS`              | No       | `0`             | Number of reverse proxies in front of the app                                |
| `LOG_LEVEL`                     | No       | `info`          | `debug`, `info`, `warn`, `error` or `silent`                                 |
| `DATABASE_POOL_MAX`             | No       | `10`            | Database connections per app process                                         |
| `DATABASE_STATEMENT_TIMEOUT_MS` | No       | `5000`          | PostgreSQL cancels queries that run longer                                   |
| `RATE_LIMIT_API_PER_MINUTE`     | No       | `100`           | Requests per minute per IP on `/api/v1`                                      |
| `RATE_LIMIT_AUTH_PER_MINUTE`    | No       | `20`            | Requests per minute per IP on `/api/v1/auth`                                 |

When a query hits the statement timeout, or no database connection frees up within 5 seconds, the API answers 503 `SERVICE_UNAVAILABLE` with `Retry-After: 1` instead of 500. A traffic spike then slows clients down instead of tying up the database.

Behind a reverse proxy, set `TRUST_PROXY_HOPS`. Otherwise all clients share one rate limit.

## Redis

Redis holds state that every copy of the app must share. For now that is the rate limit counters: each request adds one to a counter for the client's IP, which expires after the one-minute window. With 4 copies behind a load balancer, a client still gets 100 requests a minute in total, not 100 per copy.

Nothing in Redis is the only copy of anything, so the local container doesn't save to disk and drops the least recently used keys when it reaches 512 MB.

Background jobs use a second Redis, `redis-queue` on port 6380 (`QUEUE_REDIS_URL`). Jobs must never be dropped, so it is set up the opposite way: it saves every write to disk, and when memory is full it refuses new writes instead of evicting keys. Only job queues live there. A job that can't be added within 5 seconds fails at once, so a request never waits on a Redis that is down.

The app refuses to start without Redis. If Redis goes down later, requests are let through without rate limits, one error per copy is logged, and the app reconnects by itself. `/ready` reports `"redis": "down"` but stays ready: taking every copy out of the load balancer would turn a Redis outage into a full one.

## Tests

`npm test` runs the unit tests and needs no database.

The API and integration tests delete data, so they refuse to run unless the database name ends in `_test` and neither Redis database number is `0`. Files go to a temporary directory. To set them up, create a database called `nodejs_app_fena_test` and a `.env.test` file:

```bash
NODE_ENV=test
PORT=3001
DATABASE_URL=postgres://postgres:postgres@localhost:5432/nodejs_app_fena_test
REDIS_URL=redis://localhost:6379/1
QUEUE_REDIS_URL=redis://localhost:6380/1
CLIENT_ORIGIN=http://localhost:5173
LOG_LEVEL=silent
JWT_SECRET=any-test-secret-that-is-at-least-32-characters
```

Then run:

```bash
npm run db:migrate:test
npm run test:all
```

## Load testing

Measures how the API holds up with millions of users. It uses its own database, `nodejs_app_fena_load`, so the dev and test databases stay small.

```bash
npm run load:setup                 # create the database and .env.load
npm run load:seed                  # 5M users
npm run load:start                 # build and start the API on port 3100
npm run load:run -- --scenario me  # in another terminal
```

`load:seed` takes `--users`; try `--users 10000` first. It deletes existing load data, and the same count always produces the same data. Every user's password is `load-test-password` and emails are `user0@load.test`, `user1@load.test` and so on. Every tenth user is a viewer. As features are added, extend the seed with their data and `load-testing/run.ts` with their scenarios.

Rows are streamed into PostgreSQL's `COPY` and the indexes are rebuilt afterwards, so memory stays flat for any size.

`load:run` sends requests at a fixed rate and reports the rate it reached, latency percentiles and failures. Results are saved to `load-testing/results/`.

| Option          | Default   | Description                                   |
| --------------- | --------- | --------------------------------------------- |
| `--scenario`    | `me`      | See the scenario table below                  |
| `--rate`        | `2000`    | Requests per second                           |
| `--duration`    | `30`      | Seconds, after a 5-second warmup              |
| `--connections` | `200`     | Requests in flight at once                    |
| `--users`       | `5000000` | Must match the `--users` used for `load:seed` |

| Scenario | What it sends                                                     |
| -------- | ----------------------------------------------------------------- |
| `me`     | `GET /auth/me` for random users: an authenticated database read   |
| `login`  | Logins. argon2 is slow on purpose, so use a rate like `--rate 20` |

The test signs access tokens for 5,000 random users itself instead of logging them in. The load generator runs on the same machine as the API and database, so treat the numbers as a way to compare changes, not as production capacity.

### Several copies of the API

`docker-compose.yml` can run the API as several containers behind nginx, against the load-test database. They read `.env.load`, so run `npm run load:setup` first.

```bash
npm run scaling:up     # build and start 4 copies, nginx and a payments worker
npm run load:run -- --scenario me --rate 8000 --connections 400 --url http://localhost:3200
npm run scaling:down   # stop them

docker compose --profile scaling up -d --scale api=2 api   # change the number of copies
docker compose --profile scaling up -d --scale payments-worker=2 payments-worker
```

nginx sends each request to the copy with the fewest requests in progress and notices new or removed copies within 5 seconds. Each copy opens up to `DATABASE_POOL_MAX` (20) database connections, so keep copies × 20 below PostgreSQL's `max_connections` (200).

## Scripts

| Script                                           | Description                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `npm run dev`                                    | Start the whole shop: containers, migrations, seed, the API, one worker of each kind and the frontend, with reload |
| `npm run dev:backend`                            | The same without the frontend                                                                                      |
| `npm run dev:api` / `npm run dev:payments`       | Start only the API or a payments worker, with reload                                                               |
| `npm run dev:emails`                             | Start only an emails worker, with reload                                                                           |
| `npm run dev:maintenance`                        | Start only a maintenance worker, with reload                                                                       |
| `npm run dev:worker`                             | Start one worker for every queue, with reload                                                                      |
| `npm run outage -- <payments\|emails> <on\|off>` | Take a simulated service down, or bring it back                                                                    |
| `npm run services:up` / `npm run services:down`  | Start or stop the containers                                                                                       |
| `npm run services:logs`                          | Follow the container logs                                                                                          |
| `npm run scaling:up` / `npm run scaling:down`    | Start or stop 4 API copies behind nginx                                                                            |
| `npm run production:up` / `production:down`      | Start or remove the production-like shop                                                                           |
| `npm run production:logs`                        | Follow the production-like shop's logs                                                                             |
| `npm run db:seed:shop`                           | Add the generated shop to the database                                                                             |
| `npm run build` / `npm start`                    | Compile and run the build                                                                                          |
| `npm run start:worker`                           | Run the built worker, for every queue                                                                              |
| `npm run lint` / `npm run format:check`          | Check code quality                                                                                                 |
| `npm run typecheck`                              | Check types                                                                                                        |
| `npm run db:create-migration <name>`             | Create a migration                                                                                                 |
| `npm run db:migrate` / `npm run db:rollback`     | Apply or undo a migration                                                                                          |
| `npm run user:set-role -- <email> <role>`        | Change a user's role                                                                                               |

## Project structure

```text
src/
  app/                Dependency wiring
  config/             Environment validation and app config
  features/auth/      Users, sessions, tokens and the requireAuth middleware
  features/products/  The catalogue
  features/orders/    Pricing, placing orders and asking for their payment
  features/payments/  Payment provider, payments queue, producer and consumer
  features/emails/    Email sender, the confirmation, emails queue, producer and consumer
  features/maintenance/  Scheduled jobs: expiry, outbox relay and redrive
  infrastructure/     Logger, database, Redis, job queue, file storage and request context
  routes/             API router
  scripts/            Operator commands, such as changing a user's role or an outage
  server/             HTTP server start and graceful shutdown
  shared/             Errors, HTTP helpers, permissions, pagination types and outage switches
  tests/              Unit, integration and API tests
  worker.ts           Background job worker (a separate process)
database/migrations/
nginx/                Load balancer config for the scaled API
load-testing/         Data generator and load test
```

Each feature follows the same flow: route, controller, service, repository, created in its `<name>.feature.ts` and registered in [src/features/createFeatures.ts](src/features/createFeatures.ts). Controllers declare their Zod schemas through `validatedHandler`, which types the validated input.

## Production-like environment

The whole shop runs as it would in production, on one machine, with one command. It needs Docker and the frontend repository (`react-app-fena`) next to this one (or `FRONTEND_DIR` set to its folder):

```bash
npm run production:up     # build, start, and wait until everything is healthy
```

The shop is then on **http://localhost:8000**. The first start builds the images and seeds the database, which takes a minute or two; later starts take seconds.

[docker-compose.production.yml](docker-compose.production.yml) is its own compose project (`fena-production`), with its own database, Redis and volumes, so it never touches development's containers or data:

| Service                | Copies | What it does                                                                              |
| ---------------------- | ------ | ----------------------------------------------------------------------------------------- |
| `web`                  | 1      | nginx: serves the built frontend, and spreads `/api` across the API copies, on one origin |
| `api`                  | 4      | The API, `NODE_ENV=production`                                                            |
| `payments-worker`      | 4      | Takes payments and refunds; every copy takes jobs from the same queue                     |
| `emails-worker`        | 4      | Sends the emails                                                                          |
| `setup`                | once   | Applies the migrations, then seeds; the app starts only once it has finished              |
| `postgres`             | 1      | The shop's database, on `127.0.0.1:5433` to look at it                                    |
| `redis`, `redis-queue` | 1 each | Rate limits, and the job queues (saved to disk)                                           |

**Database connections**: PostgreSQL accepts 100. Each API copy opens at most 10 and each worker 5 (`DATABASE_POOL_MAX`), since a worker holds a connection only while it reads or saves a row, not while it waits 3 to 5 seconds for the provider: 4 × 10 + 8 × 5 = 80 at most. Before adding copies, check that the sum stays under 100; for many more, put PgBouncer in front of the database.

Copies are not added automatically: Compose runs the number set in the file, or given with `--scale`. A container platform (Kubernetes with KEDA, ECS) could add workers when the queue grows.

Every API copy and worker shares one volume for the files the app writes, so an email one worker sends can be read back by any API copy.

**The seed** ([src/scripts/seedShop.ts](src/scripts/seedShop.ts)) adds a medium-sized shop next to the example data: 1,000 customers with 2,000 coupons, 500 products and 20,000 orders over the last 180 days, paid, expired or refunded, with their items, payment attempts, and confirmation and refund emails. Customers' order counts and used coupons match the orders. The example customers (such as `oliver.bennett@example.com`) are left as they are, so they can be used by hand. It runs once; later starts keep the data.

**Settings**: the first `production:up` creates `.env.production` from [.env.production.example](.env.production.example), with a random `JWT_SECRET`. The database, Redis and `CLIENT_ORIGIN` are set in the compose file.

```bash
npm run production:logs                                      # follow every service's logs
docker compose -f docker-compose.production.yml ps           # what runs, and whether it is healthy
docker compose -f docker-compose.production.yml up -d --scale api=5   # one more API copy (90 connections)
npm run production:down                                      # stop and remove it, keeping the data
docker compose -f docker-compose.production.yml down -v      # remove the data too
```

**What it doesn't have yet**:

- No maintenance worker: expiring unpaid orders, the outbox relay and the redrive jobs are not part of this version (see [Known limitations](#known-limitations)). So an unpaid order stays `pending` after its 10 minutes, and the seed's few `dead` confirmation emails are never sent again.
- One machine. A real deployment would run the same images on a container platform (ECS, Kubernetes) across machines, with a managed PostgreSQL and Redis, S3 instead of the shared volume (see [Background jobs](#background-jobs)), secrets from a secrets manager, HTTPS in front, and logs and metrics collected centrally.

## Docker

```bash
docker build -t nodejs-app-fena .

# Apply migrations
docker run --rm -e DATABASE_URL=... nodejs-app-fena \
  node_modules/.bin/node-pg-migrate up -m database/migrations

# Change a user's role
docker run --rm -e DATABASE_URL=... -e REDIS_URL=... -e QUEUE_REDIS_URL=... -e CLIENT_ORIGIN=... -e JWT_SECRET=... nodejs-app-fena \
  node dist/scripts/setUserRole.js ana@example.com viewer

# Start the app
docker run -p 3000:3000 -e PORT=3000 -e DATABASE_URL=... -e REDIS_URL=... -e QUEUE_REDIS_URL=... -e CLIENT_ORIGIN=... -e JWT_SECRET=... nodejs-app-fena
```
