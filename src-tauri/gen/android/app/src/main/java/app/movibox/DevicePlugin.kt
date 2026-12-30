package app.movibox

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.webkit.MimeTypeMap
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class SecretArgs {
  lateinit var name: String
  var value: String? = null
}

@InvokeArg
class FileArgs {
  lateinit var path: String
}

@InvokeArg
class TransferArgs {
  var active: Boolean = false
  var text: String = ""
}

@InvokeArg
class BarsArgs {
  var light: Boolean = false
}

/**
 * The Android half of `src-tauri/src/moviebox/device.rs`. Only the app's own native code calls
 * it; the page cannot. A refusal is always a fixed sentence, never something that was stored.
 */
@TauriPlugin
class DevicePlugin(private val activity: Activity) : Plugin(activity) {
  private val vault by lazy { KeyVault(activity.applicationContext) }

  @Command
  fun secretGet(invoke: Invoke) {
    val args = invoke.parseArgs(SecretArgs::class.java)
    try {
      invoke.resolve(JSObject().put("value", vault.get(args.name)))
    } catch (failure: Exception) {
      invoke.reject("Android's keystore could not read the saved key")
    }
  }

  @Command
  fun secretSet(invoke: Invoke) {
    val args = invoke.parseArgs(SecretArgs::class.java)
    try {
      vault.put(args.name, args.value.orEmpty())
      invoke.resolve()
    } catch (failure: Exception) {
      invoke.reject("Android's keystore could not save the key")
    }
  }

  @Command
  fun secretDelete(invoke: Invoke) {
    val args = invoke.parseArgs(SecretArgs::class.java)
    invoke.resolve(JSObject().put("existed", vault.remove(args.name)))
  }

  /** Hands a downloaded file to whichever app plays it, with leave to read that one file. */
  @Command
  fun openFile(invoke: Invoke) {
    val file = File(invoke.parseArgs(FileArgs::class.java).path)
    if (!file.isFile) {
      invoke.reject("The file is no longer on this phone")
      return
    }
    try {
      val address = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
      val kind = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "video/*"
      activity.startActivity(
        Intent(Intent.ACTION_VIEW)
          .setDataAndType(address, kind)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      )
      invoke.resolve()
    } catch (missing: ActivityNotFoundException) {
      invoke.reject("No app on this phone can play this file. Install a video player, then try again.")
    } catch (outside: IllegalArgumentException) {
      invoke.reject("Android cannot hand a file from this folder to another app")
    }
  }

  @Command
  fun notificationSettings(invoke: Invoke) {
    val settings =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
      } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
      }
    try {
      activity.startActivity(settings)
      invoke.resolve()
    } catch (missing: ActivityNotFoundException) {
      invoke.reject("Could not open Android's notification settings")
    }
  }

  /** Dark icons in the status and navigation bars over a light page, light ones over a dark page. */
  @Command
  fun systemBars(invoke: Invoke) {
    val light = invoke.parseArgs(BarsArgs::class.java).light
    val bars = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
    bars.isAppearanceLightStatusBars = light
    bars.isAppearanceLightNavigationBars = light
    invoke.resolve()
  }

  /** What Back does at the first screen of any app: step aside, keep running. */
  @Command
  fun leave(invoke: Invoke) {
    activity.moveTaskToBack(true)
    invoke.resolve()
  }

  /** Starts or stops the service that keeps MoviBox running while it downloads. */
  @Command
  fun transfers(invoke: Invoke) {
    val args = invoke.parseArgs(TransferArgs::class.java)
    val service = Intent(activity, TransferService::class.java).putExtra(TransferService.TEXT, args.text)
    try {
      if (args.active) {
        ContextCompat.startForegroundService(activity, service)
      } else {
        activity.stopService(service)
      }
      invoke.resolve()
    } catch (refused: IllegalStateException) {
      // Android lets only an app that is on screen start this service.
      invoke.reject("Android did not let MoviBox keep downloading in the background")
    }
  }
}
