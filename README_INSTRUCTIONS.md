# Fena assessment: the Orders module

This file is the short guide for reviewers. It covers what was built, how to run it, the technical decisions, the known limitations and how AI was used. The full technical reference (API, settings, scripts) is in [README.md](README.md).

## The project

The project is a small shop: customers browse products, place an order with an optional coupon and pay for it. The order's page then follows the payment and the confirmation email until they're done. A paid order can be refunded within 14 days.

| Repository                                              | What it holds                                                                                                         |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Backend:** https://github.com/Dezaaan/nodejs-app-fena | The API, the background workers, the database migrations and seed data, Docker Compose for development and production |
| **Frontend:** https://github.com/Dezaaan/react-app-fena | The React app: products, cart, checkout, orders list, the order page                                                  |

### The starter projects these were built on

The assessment wasn't started from an empty folder. Both repositories continue from two of my earlier projects. I started those with ChatGPT (first the free version, then the paid one) and continued them with Claude:

- backend: https://github.com/Dezaaan/nodejs-app-claude
- frontend: https://github.com/Dezaaan/react-app-claude

These came with project setup, configuration, logging, error handling, an API client, shared UI components, login with roles, rate limits, a job queue and load testing. The first commits in both repositories (4 December) are that base. Everything about products, orders, payments, emails and refunds was built for this assessment. Three parts of the base are worth knowing about:

- **Pagination with cursors** comes from the starter projects. The products list uses it, because it's the page customers visit most and cursors stay fast on large tables. The orders list uses simple page numbers.
- **Login and permissions** exist on both sides (accounts, sessions, `user` and `viewer` roles), but **they are switched off for this assessment**. The brief puts customer authentication out of scope, so the orders and products routes are public. On the frontend every page is open, and the customer is identified by the email in the order.
- **Load testing** (`load-testing/`, `npm run load:*`, the `.env.load` file and its `_load` database) also comes from the backend starter. It only covers login and was not extended to orders. **You don't need to look at it** when reviewing this assessment.

## Running it

You need Node.js 22 and Docker (working without `sudo`). Clone both repositories into the same folder, so the backend finds the frontend at `../react-app-fena`:

```bash
git clone https://github.com/Dezaaan/nodejs-app-fena.git
git clone https://github.com/Dezaaan/react-app-fena.git
```

### Development: one copy of everything, with reload

```bash
cd react-app-fena && npm install && cd ..
cd nodejs-app-fena && npm install
cp .env.example .env      # works as it is; for a real secret: JWT_SECRET=$(openssl rand -hex 32)
npm run dev
```

Open **http://localhost:5173**. Use `localhost`, not `127.0.0.1`.

`npm run dev` starts PostgreSQL, two Redis instances and Adminer in Docker. It then applies the migrations and seeds customers, coupons and products. Finally it starts one API, one payments worker, one emails worker and the frontend, all reloading on code changes. Ctrl+C stops them.

The database can be browsed at http://localhost:8080 (system PostgreSQL, server `postgres`, user and password `postgres`, database `nodejs_app_fena`).

### Production-like: several copies, one command

```bash
cd nodejs-app-fena
npm run production:up     # builds, migrates, seeds, waits until everything is healthy
```

Open **http://localhost:8000**. The first start takes a minute or two. It creates `.env.production` with a random secret, builds the images and seeds a larger shop: 1,000 customers, 500 products, 2,000 coupons and 20,000 past orders. It runs:

- nginx serving the built frontend and spreading `/api` across the API copies;
- 4 API copies, 4 payments workers and 4 emails workers;
- its own PostgreSQL, Redis and file storage volume.

The workers open at most 5 database connections each, so the whole shop stays at 80 of PostgreSQL's 100. `npm run production:logs` follows the logs, and `npm run production:down` stops it and keeps the data. Development and production use different ports and data, so both can run at once.

### Tests

```bash
# backend
npm test                  # unit tests, no database needed
npm run test:all          # unit, integration and API tests: needs a .env.test, see README.md "Testing"
# frontend
npm test
```

GitHub Actions runs formatting, lint, typecheck, build and every test on each pull request.

The tests aim at the places where money or stock could go wrong, not at a coverage number. Backend API and worker tests run against a real PostgreSQL and Redis, because locks and transactions can't be trusted with mocks:

- **Placing orders:**
  - two orders for the last units: only one gets them;
  - the same request sent twice at once places one order (idempotency key);
  - a coupon can be used only once;
  - short stock places nothing;
  - a made-to-order product can go below zero.
- **Pricing:** coupons by category, expired or another customer's coupon, currencies and VAT (unit tests).
- **Payments:**
  - a charge uses the attempt's id as its key;
  - a decline leaves the order open for a retry;
  - no answer from the provider means asking again with the same key;
  - after the last try the job goes to the dead-letter queue;
  - a job that runs twice doesn't charge twice.
- **Refunds:**
  - a refund runs once even when its job runs twice;
  - the completed count goes down but never below 0;
  - a charge that arrives after the order expired is refunded automatically.
- **Emails:** sent once per order, retried on failure, dead-lettered after the last try.
- **Frontend:** checkout, the order page through every payment, email and refund state, and the refund button, all against a mock backend (MSW).

## Technologies

| Part             | Choice                                                         | Why                                                                                                                                                |
| ---------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| API              | Node.js 22, TypeScript, Express 5, zod                         | One typed language on both sides. zod checks every request and every setting at start-up.                                                          |
| Database         | PostgreSQL 17 (`pg`, plain SQL, `node-pg-migrate`)             | Orders, stock and payments need transactions and row locks. Plain SQL keeps those locks visible.                                                   |
| Queue            | BullMQ on its own Redis 8 instance                             | Payments and emails run in background workers with retries, backoff and dead letters. The queue's Redis never evicts data, unlike the cache Redis. |
| Cache and limits | Redis 8                                                        | Rate limits shared by every API copy.                                                                                                              |
| Frontend         | React 19, Vite, React Router 7, TanStack Query 5, SCSS modules | TanStack Query keeps server data cached and polls an order while it's in progress.                                                                 |
| Tests            | Vitest; Testing Library and MSW on the frontend                | Backend integration and API tests run against real PostgreSQL and Redis. Frontend tests run against a mock backend.                                |
| Running it       | Docker Compose, nginx                                          | One command for production-like; nginx serves the app and spreads load across the API copies.                                                      |
| Logs             | pino                                                           | Structured JSON logs, with the request, order and job ids.                                                                                         |

## Architecture

```mermaid
flowchart LR
  B[Browser] --> N[nginx<br/>frontend + /api proxy]
  N --> A[API copies x4]
  A -->|orders, stock, payments, emails<br/>in one transaction| P[(PostgreSQL)]
  A -->|add job| Q[(Redis: queues)]
  A -->|rate limits| R[(Redis: cache)]
  Q --> PW[Payments workers x4]
  Q --> EW[Emails workers x4]
  PW -->|charge / refund| PP[Payment provider<br/>simulated]
  PW --> P
  PW -->|confirmation email job| Q
  EW -->|send| ES[Email server<br/>simulated]
  EW --> P
  EW -->|.eml file| S[(Shared storage volume)]
  A -->|read email| S
```

How an order moves through it:

1. **Place and Pay.** The API checks the coupon and stock, then in one transaction saves the order, takes the stock and records a payment attempt. It adds a payment job and answers at once (`202`).
2. **Payment.** A payments worker charges the provider with the attempt's id as the idempotency key, so a retried job can't charge twice. It saves the result: paid, or declined with a reason. A declined order can be paid again with **Retry payment** until it expires (10 minutes).
3. **Email.** A paid order gets an email row and an email job in the same transaction. An emails worker sends it and retries failed tries with backoff.
4. **Refund.** Within 14 days of payment, the customer clicks **Refund**. It goes through the same payments queue and workers as a charge, and ends with a refund email.
5. **The order page** asks `GET /orders/:id` every 2 seconds while something is in progress, and stops when everything is done.

|                           | Status                                                                                                                                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Built**                 | API, orders, coupons, stock, async payments and refunds, confirmation and refund emails, retries and dead-letter queues, several copies of every process, the frontend                                                                 |
| **Simulated**             | The payment provider (3–5 s, 30% declined) and the email server (5 s per try, 30% of tries fail). Both are behind interfaces, so a real provider replaces one class. Sent emails are saved as `.eml` files instead of being delivered. |
| **Needed for production** | A real payment provider and email service, managed PostgreSQL and Redis, file storage such as S3, and the maintenance jobs from PR #13                                                                                                 |

A diagram with more detail (the payment and refund flows step by step) is also published as a page: https://claude.ai/artifact/BsjHTU99LUecr91SK6pCFK

## Technical decisions and business assumptions

**Technical**

- **Payments are asynchronous.** The API never waits for the provider, so a slow or failing provider can't block requests. The frontend has one **Place and Pay Order** button, but the backend keeps placing and paying as separate steps, so a declined payment can be retried without a new order.
- **The domain tables are the outbox.** `payment_attempts` and `email_notifications` are written in the same transaction as the order change. The queue job's id is the row id, so the same row can't be queued twice.
- **One queue per kind of work** (`payments`, `emails`), each with its own workers and its own dead-letter queue, so a slow email server doesn't hold up payments.
- **Safe with several copies.** Stock changes, payments and refunds lock their rows (`FOR UPDATE`). Running 4 copies of each worker was tested with 40 orders at once.
- **Polling instead of push.** It's the simplest approach that works. Server-sent events or WebSockets would save requests in a real deployment.

**Business assumptions** (the brief doesn't say)

- Coupons are single-use, and their codes are unique per customer. A coupon without a category discounts every item.
- One coupon per order. A coupon that can't be used (expired, already used, or no item in its category) is refused with the reason. The customer sees the price with and without the discount before placing the order.
- When a product allows selling out of stock, its stock goes negative so the oversold count is visible. Otherwise an order that would oversell is refused.
- A declined card is a final answer for that attempt and is never retried automatically. Only the customer retries it.
- Refunds: the customer asks from the order's page, within 14 days of payment. A refund is for the whole order, once. It takes 1 off the customer's completed orders count and sends a refund email. Stock isn't given back (the goods may have been sent) and the coupon stays used.
- A paid order adds 1 to the customer's completed orders count, in the same transaction.

## How the work was done

The work went step by step, with one branch and one pull request per step in each repository:

1. products list;
2. orders tables;
3. orders API and the order pages;
4. payments worker;
5. confirmation emails;
6. refunds;
7. production-like environment;
8. one-command development;
9. env examples.

Before each step, the open business questions were listed and I decided them before any code was written. Commits are small, one piece of business logic each, with tests in their own commits, so the history reads as a series of reviewable changes. Each step was checked by hand in the running app as well as by the tests before it was merged.

## Known limitations and what is not done

The work stopped here for lack of time:

- **Orders don't expire after 10 minutes on their own.** This is the most important gap: the brief says expiry must happen automatically. The frontend shows an unpaid order as expired once its time is up, and the API refuses to pay it (`ORDER_EXPIRED`). But the database row stays `pending`, and its stock and coupon aren't given back.
- **Emails that fail every try are not sent again later.** They stay `dead`, and the order page shows the email as delayed.
- **Jobs that never reached the queue are not recovered.** This happens if Redis was down right after the database commit. The same goes for payment jobs in the dead-letter queue, which aren't sent again.

All three are written, tested and checked by hand on the [`maintenance-jobs` branch, PR #13](https://github.com/Dezaaan/nodejs-app-fena/pull/13). It has a maintenance worker with scheduled jobs: expire orders, outbox relay, redrive payments and emails, plus a switch to simulate a provider outage. I chose not to merge it: there wasn't time to bring it in line with the later refunds and production work and test it again.

Other limitations:

- **No customer login.** Anyone who knows a customer's email can place an order for them, and the orders list is public. This is out of scope in the brief.
- **Sent emails are files on a shared volume.** Every API and worker copy has to see the same folder. See [the email inbox](#example-a-decision-i-didnt-control-the-email-inbox).
- **Products are read from PostgreSQL on every request.** The products page is the one customers visit most, so it's the first place to add a **Redis cache**: cache the list pages for a short time and clear them when a product or its stock changes. It was planned, then dropped to leave time for payments, emails and refunds.
- **The load test covers login only**, from the starter project.

## How AI was used

**The code in both repositories is fully generated by AI.** The starter projects were begun with ChatGPT; this assessment was built with **Claude Code** (Claude Opus 5.5) in VS Code. I gave Claude the assessment PDF so it had the full context, and worked with it step by step.

**I designed the application.** The architecture and the logic were mine:

- separate queues for payments and emails, each with its own producers and consumers, that scale horizontally;
- retries, dead-letter queues and background jobs that send failed work again;
- simulated payment and email services;
- Redis caching for the products page.

Claude analysed the requirements, proposed options, wrote the code and tests, and checked them. I decided, reviewed and tested by hand. The way of working:

- **Analysing requirements and planning.** Before each step Claude listed the questions the brief leaves open, with options and a recommendation, and I chose. I didn't always take the recommendation: for refunds it suggested keeping the completed orders count, and I chose to subtract 1.
- **Understanding the code.** I asked Claude to explain commits and code I didn't understand before accepting them.
- **Implementing.** Claude wrote the code in small commits, following rules I set: one piece of business logic per commit, tests separate, push after each step and wait.
- **Reviewing and correcting.** I tested every step by hand. When I disagreed with a choice or the scope, I changed it.

### Example conversations

My messages are quoted as I wrote them, shortened where marked with "…".

**Reusing what already existed.** For the products page:

> "on frontend side create new navigation link there products will be displayed in the table, you can see the implementation of the table, pagination, sorting, filtering by page and cursor in the project that we created this copy from."

**Specifying the checkout.**

> "When checkout is clicked open popup to enter the email, verify and close button. If email exists continue on the checkout page, if not display error message, that is the change I want to be done. For the coupons, diplay dropdown with available coupons and option None. If the coupon is expired then leave the error message as u have done it already."

**Questioning the orders table Claude designed.**

> "Explain orders table that u created, do we need all the fields that u created, does the idempotency key needs to be created in this step or later on when mock email service is created? The customer would also need to see their orders, order details with products and quantities, is that listed or it is already covered with current functionalities"

As a result, orders stopped copying the customer's email and the coupon's details, which are read from their own tables.

**Designing the payments.** Before any payment code was written:

> "The customer places the order and receives the answer on frontend immediately. The order is stored in database. Async operation should be created to process payment and send email to the customer with queues, producers and consumer that can be scaled horioznatally for when high traffic arrives. There will be 2 queues, one for payments and one for emails that will have separate producers and consumers, we don't want to mix them."

> "Create separate Payment service that will simulate successfull and unsucessfull payements, it can return unsucessfull payments randomly in 15% of incoming requests. Question: do we need queue and async operation for payments or we should display progress bar for user and let email to be queued and do the job in async way? Do we need new table that will track statuses of orders and payments for the outbox patern?"

**Adding failure handling.**

> "We should also include dead letter queue when some of the services or workers crashes, and the payments or email sending is not done, in that case we can add another background job that will check for failed payments and emails, and send them once again when services come alive"

> "Regarding dead letter queue, is it better to have one queue and just have the type of the operation that is failed, or we will have separate queues for different operations?"

We chose one dead-letter queue per main queue.

**Planning caching.**

> "This is the most important part in the system along with products where we will add caching with Redis on the backend side later, since the customers are visiting that page a lot."

**Setting the scope and asking first.** When the expiry branch wasn't merged:

> "Create refund functionality to work for master, if there are some functionalities that can not work because maintenance-jobs is not merged then let it as limitation. Also create branch to run the application in production mode, if there are some question please first ask and then proceed to the work"

Claude asked seven questions before writing any code, and on one of them I chose differently from its recommendation.

**Setting how the work is committed.**

> "when commiting, create multiple smaller commits with separate bussines logic, tests are also going in separate commit"

### Example: a decision I didn't control (the email inbox)

The brief asks for a confirmation email after payment. This is what I asked for:

> "actually the functionality to see the email can be simulated with toast message and the button to open the email chich can be represented in modal or new page, popup modal would be preffered"

I didn't say how the email should be stored. Claude decided by itself to:

- write every sent email to a file (`storage/email-<id>.eml`), as a simulated inbox;
- add `GET /orders/:id/confirmation-email`, which reads that file back for the frontend.

I noticed this in review and asked:

> **Me:** "was it neccessary to create storage for mail inbox and storing email into files, I think u did that because I didn't give u specified instructons, what I wanted is to generate and fetch data and display it on the fronted…"

Claude agreed that it wasn't necessary and named two simpler options:

- build the email again from the order's data whenever it's asked for;
- save the subject and text in the `email_notifications` table.

It also pointed out the cost: with several API and worker copies, the files need a shared volume, which the production-like setup now has.

**I kept it on purpose**, as an example for reviewers of what happens when the instructions to an AI leave a gap: it fills the gap with its own reasonable but bigger design. With the AI doing this much of the typing, my job was to notice those choices and decide on them. Here my correction was to question the choice, understand what it cost, and decide to keep it as a documented example.
