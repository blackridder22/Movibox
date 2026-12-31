package app.movibox

import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import java.io.File
import java.io.IOException
import java.lang.ref.WeakReference

/**
 * Hands a new version of MoviBox to Android to install. The native code fetched the package and
 * checked the release's signature on it (`src-tauri/src/moviebox/updates`); nothing here
 * downloads or decides. Android, for its part, replaces MoviBox only with a package signed by the
 * key of the MoviBox that is installed.
 */
object Updater {
  const val ANSWER = "app.movibox.UPDATE_ANSWER"
  private const val STORE = "updates"
  private const val JOB = 4301
  private const val CHANNEL = "updates"
  private const val NOTICE = 4302

  /**
   * The page a person asked for the install on. Android's own question is shown only over it, and
   * only while it is still on screen: Android lets no app open a screen from the background.
   */
  @Volatile private var asker: WeakReference<Activity>? = null

  /** From version 12 on, Android installs an app's own update without a tap. */
  val unattended = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

  /**
   * The person has turned on Android's "Install unknown apps" switch for MoviBox. Without it
   * Android asks before every update, and shows that switch the first time.
   */
  fun allowed(context: Context) =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()

  /** Android's screen with that switch. Only the person holding the phone turns it. */
  fun allowance(context: Context) =
    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", context.packageName, null))

  private fun store(context: Context) = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

  /**
   * Remembers the package to install. With `unattended`, Android is asked to run [UpdateJob] once
   * the phone has not been used for a while. Returns whether that is arranged, which takes a
   * version of Android that installs without a tap and the switch that lets it.
   */
  fun stage(context: Context, args: StageArgs): Boolean {
    store(context)
      .edit()
      .clear()
      .putString("package", args.path)
      .putString("version", args.version)
      .putString("note", args.note)
      .putString("text", args.text)
      .apply()
    val scheduler = context.getSystemService(JobScheduler::class.java)
    if (!args.unattended || !unattended || !allowed(context)) {
      scheduler.cancel(JOB)
      return false
    }
    val job =
      JobInfo.Builder(JOB, ComponentName(context, UpdateJob::class.java))
        .setRequiresDeviceIdle(true)
        .build()
    return scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS
  }

  fun clear(context: Context) {
    context.getSystemService(JobScheduler::class.java).cancel(JOB)
    store(context).edit().clear().apply()
    abandon(context)
  }

  private fun abandon(context: Context) {
    val installer = context.packageManager.packageInstaller
    for (session in installer.mySessions) {
      try {
        installer.abandonSession(session.sessionId)
      } catch (gone: SecurityException) {
        // Android had already closed it.
      }
    }
  }

  /**
   * Gives the remembered package to Android. Returns why not, or nothing once Android has it.
   * `page` is the screen of the person who asked, and is left out when nobody did.
   */
  fun install(context: Context, page: Activity? = null): String? {
    asker = page?.let { WeakReference(it) }
    val saved = store(context)
    val file = File(saved.getString("package", null) ?: return "There is no update to install")
    if (!file.isFile) return "The downloaded update is no longer on this phone"
    val installer = context.packageManager.packageInstaller
    return try {
      abandon(context)
      val wish = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
      wish.setAppPackageName(context.packageName)
      wish.setSize(file.length())
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        wish.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
      }
      val id = installer.createSession(wish)
      installer.openSession(id).use { session ->
        session.openWrite("MoviBox", 0, file.length()).use { into ->
          file.inputStream().use { from -> from.copyTo(into) }
          session.fsync(into)
        }
        // The next start of MoviBox reads this note to learn which version was on its way.
        saved.getString("note", null)?.let { File(it).writeText(saved.getString("text", null).orEmpty()) }
        saved.edit().remove("failure").remove("cancelled").commit()
        val answer = Intent(context, UpdateReceiver::class.java).setAction(ANSWER)
        // Android adds the outcome to the answer, so it has to be allowed to change it.
        val changeable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        session.commit(
          PendingIntent.getBroadcast(context, id, answer, PendingIntent.FLAG_UPDATE_CURRENT or changeable)
            .intentSender
        )
      }
      null
    } catch (failure: IOException) {
      "Android could not take the update. Check the free space on this phone."
    } catch (failure: SecurityException) {
      "Android did not let MoviBox install the update"
    }
  }

  private fun shown(page: Activity) =
    (page as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == true

  /** Keeps the first reason: giving a package back to Android makes it answer a second time. */
  fun failed(context: Context, why: String, cancelled: Boolean) {
    val saved = store(context)
    if (saved.contains("failure")) return
    saved.edit().putString("failure", why).putBoolean("cancelled", cancelled).commit()
  }

  /** Why Android did not install the package, told once. */
  fun refusal(context: Context): Pair<String?, Boolean> {
    val saved = store(context)
    val told = Pair(saved.getString("failure", null), saved.getBoolean("cancelled", false))
    if (told.first != null) saved.edit().remove("failure").remove("cancelled").apply()
    return told
  }

  /** Android's answer to a package it was given. A success never arrives: it ends MoviBox. */
  fun answered(context: Context, answer: Intent) {
    when (val status = answer.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
      PackageInstaller.STATUS_SUCCESS -> {}
      PackageInstaller.STATUS_PENDING_USER_ACTION -> {
        val question =
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            answer.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
          } else {
            @Suppress("DEPRECATION") answer.getParcelableExtra(Intent.EXTRA_INTENT)
          }
        val page = asker?.get()?.takeIf { shown(it) }
        if (page != null && question != null) {
          page.startActivity(question)
        } else {
          // Nobody is there to answer. The package stays, to be installed from MoviBox.
          failed(context, "Android asks before it installs this update. Install it from MoviBox.", false)
          abandon(context)
        }
      }
      else ->
        failed(
          context,
          when (status) {
            PackageInstaller.STATUS_FAILURE_ABORTED -> "The update was not installed."
            PackageInstaller.STATUS_FAILURE_STORAGE -> "This phone has too little free space for the update."
            PackageInstaller.STATUS_FAILURE_CONFLICT ->
              "Android refused the update: it does not match the MoviBox installed on this phone."
            PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "This update does not fit this phone."
            PackageInstaller.STATUS_FAILURE_BLOCKED -> "This phone's settings do not let MoviBox install updates."
            PackageInstaller.STATUS_FAILURE_INVALID -> "Android found the update package unusable."
            else -> "Android could not install the update."
          },
          status == PackageInstaller.STATUS_FAILURE_ABORTED,
        )
    }
  }

  /**
   * Runs in the new version, right after Android has put it in place. Android does not reopen an
   * app it has replaced, so a notification says the update is in and opens MoviBox when tapped.
   */
  fun arrived(context: Context) {
    val saved = store(context)
    val version = saved.getString("version", null)
    saved.getString("package", null)?.let { File(it).delete() }
    saved.edit().clear().apply()
    // Someone installing a package by hand already knows.
    if (version != BuildConfig.VERSION_NAME) return
    val notices = NotificationManagerCompat.from(context)
    if (!notices.areNotificationsEnabled()) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      context
        .getSystemService(NotificationManager::class.java)
        .createNotificationChannel(
          NotificationChannel(CHANNEL, "App updates", NotificationManager.IMPORTANCE_DEFAULT)
        )
    }
    val open =
      PendingIntent.getActivity(
        context,
        0,
        context.packageManager.getLaunchIntentForPackage(context.packageName),
        PendingIntent.FLAG_IMMUTABLE,
      )
    val notice =
      NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_movibox)
        .setContentTitle("MoviBox was updated")
        .setContentText("Version $version is installed. Tap to open MoviBox.")
        .setContentIntent(open)
        .setAutoCancel(true)
        .build()
    try {
      notices.notify(NOTICE, notice)
    } catch (refused: SecurityException) {
      // Notifications were switched off in the meantime.
    }
  }
}

/**
 * Android starts this once the phone has not been used for a while, which is when replacing
 * MoviBox interrupts nobody: no page is open and no video is being handed to a player.
 */
class UpdateJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    Thread {
        // A download in progress keeps its place: Android offers this job again later.
        val busy = TransferService.running
        if (!busy) Updater.install(applicationContext)?.let { Updater.failed(applicationContext, it, false) }
        jobFinished(params, busy)
      }
      .start()
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean = false
}

class UpdateReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      Updater.ANSWER -> Updater.answered(context, intent)
      Intent.ACTION_MY_PACKAGE_REPLACED -> Updater.arrived(context)
    }
  }
}
