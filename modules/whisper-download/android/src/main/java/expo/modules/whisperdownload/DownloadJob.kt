package expo.modules.whisperdownload

import android.app.job.JobParameters
import android.app.job.JobService
import androidx.annotation.RequiresApi

/**
 * Android 14 and later: a "user-initiated data transfer". Android runs it for
 * as long as it takes, gives it a network that fits, stops it when that is lost
 * and starts it again when there is a new one, also after a restart of the phone.
 */
@RequiresApi(34)
class DownloadJob : JobService() {
  private val downloads by lazy { Downloads.get(this) }

  private val JobParameters.item get() = extras.getString("id") ?: ""

  override fun onStartJob(params: JobParameters): Boolean {
    val item = downloads.wanted(params.item) ?: return false
    setNotification(params, params.jobId, downloads.note(item), JOB_END_NOTIFICATION_POLICY_REMOVE)
    downloads.run(item, params.network) { jobFinished(params, false) }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean =
    downloads.interrupted(params.item, offline = params.stopReason == JobParameters.STOP_REASON_CONSTRAINT_CONNECTIVITY)

  override fun onNetworkChanged(params: JobParameters) = downloads.network(params.item, params.network)
}
