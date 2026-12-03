package expo.modules.widgetprops

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// expo-widgets saves a widget's props (including what its buttons changed) here, but has no JS call to read them back.
class WidgetPropsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WidgetProps")

    Function("read") { name: String ->
      val context = appContext.reactContext ?: return@Function null
      context.getSharedPreferences("expo.modules.widgets", Context.MODE_PRIVATE).getString("__expo_widgets_${name}_props", null)
    }
  }
}
