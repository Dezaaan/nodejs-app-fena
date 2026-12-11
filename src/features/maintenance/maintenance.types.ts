// Work the maintenance worker runs on a timer, whether or not anyone is
// using the shop: expiring unpaid orders, queueing again what the queues
// lost, and sending dead jobs again.
export type MaintenanceTask = {
  // Also the id of its schedule and the name of its jobs.
  name: string;
  everyMs: number;
  // Safe to run twice at once, by two workers: each row is handled once.
  run(): Promise<void>;
};

export type MaintenanceJob = {
  task: string;
};
