package app.artha.android;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

/** Retries queued captures and dose reports once a network is available (exponential backoff). */
public class QueueJobService extends JobService {
  private static final int JOB_ID = 4201;
  private static final long INITIAL_BACKOFF_MS = 30_000L;
  private static final long RUN_BUDGET_MS = 8 * 60_000L;

  static void schedule(Context context) {
    Context app = context.getApplicationContext();
    JobScheduler js = app.getSystemService(JobScheduler.class);
    if (js == null || js.getPendingJob(JOB_ID) != null) return;
    JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(app, QueueJobService.class))
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setBackoffCriteria(INITIAL_BACKOFF_MS, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
        .build();
    try {
      js.schedule(job);
    } catch (RuntimeException e) {
      // Too many scheduled jobs / scheduler unavailable: the next SMS or app launch retries anyway.
    }
  }

  static void cancel(Context context) {
    JobScheduler js = context.getApplicationContext().getSystemService(JobScheduler.class);
    if (js != null) js.cancel(JOB_ID);
  }

  @Override
  public boolean onStartJob(final JobParameters params) {
    final Context app = getApplicationContext();
    new Thread(() -> {
      long deadline = System.currentTimeMillis() + RUN_BUDGET_MS;
      boolean retry = Forwarder.flush(app, deadline);
      boolean doses = DoseSync.flush(app, deadline);
      jobFinished(params, retry || doses);
    }, "artha-queue-job").start();
    return true;
  }

  @Override
  public boolean onStopJob(JobParameters params) {
    return true; // constraints went away mid-run: try again later
  }
}
