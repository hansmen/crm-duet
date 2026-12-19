import { Injectable } from '@nestjs/common';

/** A repeatable housekeeping job on the `maintenance` queue (CRM-042, CRM-046). */
export interface MaintenanceJob {
  name: string;
  everyMs: number;
  run: () => Promise<unknown>;
}

/**
 * Registry of the jobs of the ONE worker of the `maintenance` queue (a second worker on the same queue would fail the jobs
 * it has no handler for). Modules register in `onModuleInit`; the scheduler reads the registry at bootstrap.
 */
@Injectable()
export class MaintenanceJobs {
  private readonly jobs = new Map<string, MaintenanceJob>();

  register(job: MaintenanceJob): void {
    this.jobs.set(job.name, job);
  }

  list(): MaintenanceJob[] {
    return [...this.jobs.values()];
  }

  get(name: string): MaintenanceJob | undefined {
    return this.jobs.get(name);
  }
}
