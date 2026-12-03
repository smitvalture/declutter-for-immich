# Play Store listing

Paste into Play Console → Grow users → Store presence → Main store listing.

## App name (30 max)

Declutter

## Short description (80 max)

Swipe through photo clutter in your self-hosted Immich library.

## Full description (4000 max)

Declutter helps you clean up a self-hosted Immich photo library a few photos at a time. Every day it looks for likely clutter and shows it to you as cards: swipe left to delete, right to keep, up to decide later.

What it finds
• Duplicates, keeping the copy Immich suggests
• Bursts of near-identical shots, with the sharpest one marked to keep
• Blurry and dark photos
• Screenshots, WhatsApp and social media saves, and collages
• Old receipts, documents and notes
• Greeting cards and memes
• Dark, short and very large videos, biggest first
• New uploads, so they get a quick look before they pile up

Nothing is deleted for good until you say so
"Delete" moves a photo to Immich's trash. You can restore it from Declutter's Deleted tab or from Immich itself, until Immich empties its trash after the number of days set on your server. Empty bin on the Deleted tab deletes what Declutter trashed for good, straight away. That can't be undone. Favourites are never trashed.

It learns from your swipes
If you keep most of what a category suggests, Declutter becomes more careful about that category and only shows the clearer cases.

Home screen widgets
See how much is waiting, or keep and delete photos straight from the Quick review widget. Your choices are sent the next time you open the app.

Reminders
Get a gentle nudge when new suggestions are ready.

Your photos stay on your server
Your photos and decisions go only to the Declutter server you sign in to, which runs next to your own Immich server. You sign in with your Immich account, and Declutter can only read your photos, move them to the trash, and delete them for good when you empty the bin.

Requirements
Declutter needs a Declutter server running alongside Immich: it's free and open source, and runs as one more container in Immich's Docker Compose setup. Instructions: https://github.com/smitvalture/declutter-for-immich. It does not work with cloud photo services. To see how it works first, tap "Try with sample photos" on the sign-in screen: no server or account needed.

Declutter is an independent project and is not affiliated with Immich.

## Privacy policy (Policy → App content → Privacy policy)

https://smitvalture.in/declutter/privacy (its source lives with that website, not in this repo).

## App access (Policy → App content → App access)

Choose "All or some functionality in my app is restricted", then add instructions:

- Name: Demo mode (no account needed)
- Username and password: leave them empty.
- Any other instructions:

  Declutter normally signs in to the person's own self-hosted Declutter + Immich server, which is reachable only on
  their private network. To review the app, open it and tap "No server? Try with sample photos" below the Sign in
  button. Every screen then works on a built-in sample library of photos: swipe left to delete, right to keep,
  Delete all on burst and duplicate cards, Undo, Restore and Empty bin on the Deleted tab, Progress, and Settings.
  In this mode decisions stay on the phone (the sample photos load from picsum.photos), and the sample library
  resets when the app restarts.
