// The app's entry. The reminder task must be defined whenever JavaScript starts — also when Android wakes the app
// for the background check with no screen, where expo-router's layouts never load (logcat then said
// "No task registered for key expo-task-manager").
import './src/lib/reminders';
import 'expo-router/entry';
