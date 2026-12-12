package expo.modules.lunabackground

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.lang.ref.WeakReference

object NativeEventBridge {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var moduleRef: WeakReference<LunaBackgroundModule>? = null

  fun attachModule(module: LunaBackgroundModule) {
    moduleRef = WeakReference(module)
  }

  fun detachModule(module: LunaBackgroundModule) {
    if (moduleRef?.get() === module) {
      moduleRef = null
    }
  }

  fun emit(eventName: String, payload: Map<String, Any?>, contextForQueue: Context? = null) {
    val module = moduleRef?.get()
    if (module == null) {
      if (contextForQueue != null && (eventName == "onWakeWordDetected" || eventName == "onBackgroundTaskTriggered")) {
        ServiceStateManager.storePendingTrigger(
          contextForQueue,
          payload + mapOf("eventName" to eventName, "queuedAtMs" to System.currentTimeMillis()),
        )
      }
      return
    }
    mainHandler.post {
      try {
        module.emitJsEvent(eventName, payload)
      } catch (_: Exception) {
        // React context may be tearing down; never crash native service.
      }
    }
  }
}
