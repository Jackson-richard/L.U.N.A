package expo.modules.lunabackground

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

class LunaSyncWorker(
  appContext: Context,
  workerParams: WorkerParameters,
) : CoroutineWorker(appContext, workerParams) {
  override suspend fun doWork(): Result {
    val reason = inputData.getString(LunaWorkManager.KEY_REASON) ?: "periodic_sync"
    val nowMs = System.currentTimeMillis()
    ServiceStateManager.recordWorkerExecution(applicationContext, nowMs)

    val cfg = ServiceStateManager.loadConfig(applicationContext)
    if (!cfg.scheduledWorkflowsEnabled && reason == "periodic_sync") {
      return Result.success()
    }

    NativeEventBridge.emit(
      "onBackgroundTaskTriggered",
      mapOf(
        "source" to "work_manager",
        "kind" to "background_sync_evaluation",
        "reason" to reason,
        "triggeredAtMs" to nowMs,
      ),
      applicationContext,
    )
    return Result.success()
  }
}

object LunaWorkManager {
  const val UNIQUE_PERIODIC_WORK = "luna_periodic_background_sync"
  const val UNIQUE_IMMEDIATE_WORK = "luna_immediate_reconcile"
  const val KEY_REASON = "reason"

  fun ensurePeriodicSync(context: Context, requiresNetwork: Boolean = true) {
    val cfg = ServiceStateManager.loadConfig(context)
    if (!cfg.scheduledWorkflowsEnabled) {
      cancelPeriodicSync(context)
      return
    }

    val constraints = Constraints.Builder()
      .setRequiresBatteryNotLow(true)
      .setRequiredNetworkType(if (requiresNetwork) NetworkType.CONNECTED else NetworkType.NOT_REQUIRED)
      .build()

    val request = PeriodicWorkRequestBuilder<LunaSyncWorker>(30, TimeUnit.MINUTES)
      .setConstraints(constraints)
      .setInputData(Data.Builder().putString(KEY_REASON, "periodic_sync").build())
      .build()

    WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
      UNIQUE_PERIODIC_WORK,
      ExistingPeriodicWorkPolicy.KEEP,
      request,
    )
  }

  fun enqueueImmediateReconcile(
    context: Context,
    reason: String = "manual_reconcile",
    requiresNetwork: Boolean = false,
  ) {
    val constraints = Constraints.Builder()
      .setRequiredNetworkType(if (requiresNetwork) NetworkType.CONNECTED else NetworkType.NOT_REQUIRED)
      .build()

    val request = OneTimeWorkRequestBuilder<LunaSyncWorker>()
      .setConstraints(constraints)
      .setInputData(Data.Builder().putString(KEY_REASON, reason).build())
      .build()

    WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
      UNIQUE_IMMEDIATE_WORK,
      ExistingWorkPolicy.REPLACE,
      request,
    )
  }

  fun cancelPeriodicSync(context: Context) {
    WorkManager.getInstance(context.applicationContext).cancelUniqueWork(UNIQUE_PERIODIC_WORK)
  }

  fun cancelAll(context: Context) {
    val wm = WorkManager.getInstance(context.applicationContext)
    wm.cancelUniqueWork(UNIQUE_PERIODIC_WORK)
    wm.cancelUniqueWork(UNIQUE_IMMEDIATE_WORK)
  }
}
