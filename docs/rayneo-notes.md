# Notes for RayNeo iO developers

What I learned from running rApps on real RayNeo iO glasses that the SDK documentation does not say, or that is
easy to miss. Most of it comes from a larger private app that AskLens was trimmed from.

**Read this first.** One pair of glasses, one iPhone, SDK 1.0.0, December 2026, nearly all with version 1.1.6
of the RayNeo app. Version 1.1.10 says it makes rApps more stable, so some of this may be fixed. "Seen" means it
was in the app's log or a crash report. "Likely" means the times fit, no more. Corrections are welcome.

## When the glasses lose the phone

- **The app keeps running, its lens page does not.** `onSceneVisibilityChanged` reports `glasses` as not visible.
  With `scenes.glasses` set to `always`, RayNeo's app asks on the phone before the page comes back.
- **A new page is mostly refused** with "Glasses are waiting for an rApp launch or a screen wake". It got through
  now and then while the phone stayed locked, probably because the lens was lit just then. So
  [`lensLink.ts`](../src/lensLink.ts) tries every four seconds, and leaves the phone alone while its page is open.
- **The mic often does not come back** with the page. It answered `SOURCE_UNAVAILABLE` until the app was closed and
  opened again. The SDK has no call to restart an app, so all an app can do is say so.
- **What sets it off is not known.** With the mic open all the time there was about one loss in 15 minutes. With the mic
  used only for questions there was none in about 100 minutes. Losses came with the phone page shown and hidden.

A new page is a new scene object. Undo the subscriptions and timers of the old one, or both go on working: see
`stops` in [`GlassesScene.ts`](../src/GlassesScene.ts).

## The mic

- **Handing it over takes time.** A start right after another session ended can fail with `BUSY`, `UNAVAILABLE`,
  `ASR_FAILED` or a timeout. Try again after half a second.
- **Calls may never answer.** Put a time limit on every start and stop, and undo a start that answers late: see
  [`limit.ts`](../src/limit.ts).
- **`speechRecognition.finish()` can hang** for about 20 seconds and then fail, while the words so far are complete.
- **With `audioCapture`, share one stream.** Stopping it after each use and starting it for the next took 0.3 to 0.7
  seconds each time. One stream passed from one use to the next was ready in 4 to 12 milliseconds. AskLens does not
  need this, because it uses `speechRecognition`.
- **RayNeo's own Lifelog competes for it.** With Lifelog on, an app's stream was cut every few seconds. With it off
  that became rare. Likely the cause, not proven.

## The RayNeo app can crash after many speech sessions

Seen once in an iPhone crash report, with version 1.1.6: "Thread stack size exceeded" in a part that watches for
a slow main thread. It needs more room for each thread, and by the numbers in the report about 130 are too many. There
were 153, and 73 of them were left over, likely one for each `speechRecognition` session. `audioCapture` left none.
Only closing the RayNeo app clears them. If your app listens a lot, keep the number of speech sessions low.

## Sound

- **A locked phone plays nothing.** `audioPlayback.playFile` then fails with `UNSUPPORTED`. The glasses have no speaker.
- **Do not read a WAV file's byte rate at offset 28.** Files made on a Mac can have a `JUNK` part before the format.
  Walk through the parts: see `secondsOf` in [`speech.ts`](../src/speech.ts).

## Lens and crown

- **The crown moves the focus** from button to button, and a press clicks. Turns and presses that no button takes
  arrive as keys 37, 39 and 13. One push can arrive as two presses, so ignore a second one within 400 ms.
- **A `Custom` drawing of size 0 stops the whole app** with `UI_COMMAND_INVALID`. `rapp check` does not notice. Make
  the drawing only when it is shown.
- **`GeoMap` works on the phone only.** Streets drawn as lines with `Custom` work on the glasses: 420 points,
  redrawn every second, were fine.
- **For head movement, use `sensors.imu`** with `coordinateFrame: 'sensor'`. `sensors.deviceMotion` answered
  `UNAVAILABLE`. In every lift of the head I logged, the accelerometer's y rose: see
  [`headWake.ts`](../src/headWake.ts).
- **`widgets.devices()` answered `NOT_READY`** every time.

## Network and storage

- Only `https` on port 443, only hosts named in the manifest, no wildcards, at most 16.
- `storage` holds 128 KiB in total.
- Location works only while the RayNeo app is open on an unlocked phone.

## Finding out what went wrong

An app that dies at the start says nothing itself. `rapp dev` with `rapp logs` shows the phone's own
`runtime.error`. For a crash of the RayNeo app, look on the iPhone under Settings, Privacy & Security, Analytics &
Improvements, Analytics Data for names that start with `Runner`. Other apps can have that name too.

Most of AskLens runs without glasses in `npm test`: [`test/phone.mjs`](../test/phone.mjs) stands in for the SDK,
with a mic that fails at random, a locked phone and a lost link.
