package app.movibox

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * Keeps MoviBox running while it downloads. Android suspends an app that is out of sight within
 * seconds and lets the processor sleep once the screen is off. A foreground service with a wake
 * lock is how an app says it is still working; Android shows it as an ongoing notification.
 */
class TransferService : Service() {
  private var awake: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    running = true
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      getSystemService(NotificationManager::class.java)
        .createNotificationChannel(
          NotificationChannel(CHANNEL, "Downloads in progress", NotificationManager.IMPORTANCE_LOW)
        )
    }
    val open =
      PendingIntent.getActivity(
        this,
        0,
        packageManager.getLaunchIntentForPackage(packageName),
        PendingIntent.FLAG_IMMUTABLE,
      )
    val notice =
      NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(android.R.drawable.stat_sys_download)
        .setContentTitle(getString(R.string.app_name))
        .setContentText(intent?.getStringExtra(TEXT).orEmpty())
        .setContentIntent(open)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .build()
    val kind =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      else 0
    ServiceCompat.startForeground(this, NOTICE, notice, kind)
    if (awake == null) {
      awake =
        getSystemService(PowerManager::class.java)
          .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MoviBox:downloads")
          .apply { acquire(LONGEST) }
    }
    return START_NOT_STICKY
  }

  // From Android 15 on, this kind of service may run six hours a day; then Android asks it to stop.
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  override fun onDestroy() {
    running = false
    awake?.let { if (it.isHeld) it.release() }
    awake = null
    super.onDestroy()
  }

  companion object {
    const val TEXT = "text"

    /** Something is downloading. An update waits for that to end. */
    @Volatile var running = false
    private const val CHANNEL = "transfers"
    private const val NOTICE = 4201
    private const val LONGEST = 6 * 60 * 60 * 1000L
  }
}
