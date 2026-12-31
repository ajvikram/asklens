# AskLens

Ask any LLM from RayNeo iO glasses. You talk, the answer streams onto the lens, and you pick the model:
Ollama, LM Studio, vLLM or llama.cpp at home, or a cloud provider. Anything that offers an
OpenAI-compatible `/v1/chat/completions` works.

![Four lens screens: the home screen, a question as it is spoken, the answer, and the home screen with a timer and a list](docs/lens.png)

![Four more lens screens: a storm warning on the home screen, Spanish translated into English, a run with distance, time, pace and a map of the trail, and an urgent flood warning with an OK button](docs/new.png)

These pictures are drawn by the app's own code in a browser, with sample data. They are not photos of the glasses.

![The glasses send your words to AskLens on the phone, which asks your LLM over https and streams the answer back](docs/flow.png)

- **A home screen.** Clock, date, weather, your timers and your to-do list.
- **Weather warnings** for the next three days: official alerts in the US, and strong wind, heavy rain, snow, ice,
  hail, heat and cold from the forecast everywhere. A tornado, flash flood or similar warning beeps and waits for **OK**.
- **Live translation.** Say "Translate Spanish", and what others say in Spanish shows in your language after each
  pause. Your own model translates.
- **Workouts.** Walk, run, hike or ride with distance, time, pace and a small map of your trail.
- **Timers and a list by voice**, without the model: see [What you can say](#what-you-can-say).
- **Hands-free.** The mic opens when the app starts and after each answer. Ask, pause, and it sends. Say
  "stop" or press **Stop** to end an answer or its voice. The mic closes by itself after about 20 seconds.
- **Mute**, while the mic is open, closes it and keeps it closed until **Unmute**. **Ask** still works, for one
  question at a time.
- **Or the crown.** Turn it to a button, press to choose.
- **Follow-up questions.** The last eight messages go along with each question. **New** starts over.
- **Back to the home screen.** An answer nobody uses leaves the lens after a minute, or later if it is long. A
  question within ten minutes still follows on from it.
- **Dark lens**, if you switch it on: the home screen goes dark after 20 seconds without use. Lift your head or
  press the crown to light it. Off at first.
- **Reasoning models.** Their thinking stays off the lens.
- **Spoken answers**, if your server has `/v1/audio/speech`. They play on the phone's speaker.

It is an rApp: it runs inside the official RayNeo app and uses RayNeo's SDK. This project is not made or
endorsed by RayNeo.

**Status:** early. AskLens is a trimmed version of an app I built and tested on real RayNeo iO glasses. This
trimmed version has been tried on them with Google Gemini, and with a simulated phone and a real vLLM server.
What is new since 0.4.0 has only been tried with the simulated phone here: Mute, the way back after a lost link, the
dark lens, weather warnings, translation and workouts. My own app, where most of them come from, has run the dark lens and
the map drawing on real glasses.
Other providers are untested. Reports are welcome.

## What you can say

Anything else goes to your model. These stay on the phone, and work in English:

| Say | What happens |
|---|---|
| "Set a timer for 5 minutes", "20 minute timer" | It counts down on the home screen. At the end the lens says so and the phone beeps. |
| "How much time is left?", "Cancel the timer" | |
| "Add milk to my list", "Remove milk from my list" | "Show my list" numbers it, so "remove number 2 from my list" works too. |
| "What's the weather?" | Today's weather for where the phone is. |
| "Any weather warnings?" | What is coming in the next three days. |
| "Translate Spanish", "Translate" | Translates others until **Close**. Without a name, it is the language in Settings. |
| "Start a run", "I'm going for a walk", "Pause the run", "Finish my run" | Tracks a walk, run, hike or ride. |
| "Go home", "New chat", "Stop", "Mute" | |

Timers need AskLens to be open: RayNeo's app gives an rApp no way to wake up later. One that ended up to an
hour ago is shown when you open it again. The phone cannot beep while it is locked.

## Install

You need the RayNeo app with **Developer mode** on (profile icon, near the bottom).

### Ready-made, for cloud providers

1. Get `asklens-cloud.rpk` from the [latest release](https://github.com/ajvikram/asklens/releases/latest)
   and put it on the phone.
2. In the RayNeo app, open **Run and debug**, then **Import RPK**. If AskLens does not show on the glasses,
   press **Add** next to it.
3. Open AskLens on the phone. Under **Settings**, type your **API key**, change the endpoint and model if
   you like, and press **Save**.

It starts with OpenRouter and its `openrouter/auto` model. It can also reach these:

| Provider | Endpoint |
|---|---|
| OpenRouter | `https://openrouter.ai/api/v1` |
| OpenAI | `https://api.openai.com/v1` |
| Anthropic | `https://api.anthropic.com/v1` |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` |
| Groq | `https://api.groq.com/openai/v1` |
| Mistral | `https://api.mistral.ai/v1` |
| DeepSeek | `https://api.deepseek.com/v1` |
| xAI | `https://api.x.ai/v1` |
| Together | `https://api.together.xyz/v1` |
| Cerebras | `https://api.cerebras.ai/v1` |

RayNeo only lets an app reach servers that were named when it was built. So for a model at home, or another
provider, build your own.

### Your own build, for any server

This needs Node 22.18+ or 24.11+ and a server address that starts with `https://`.

```bash
npm install
npm run setup
npm run build
```

`setup` asks for the address and the model, tries them, and writes them into the app. Another address needs
`setup` and `build` again. Then put `asklens.rpk` on the phone, for example with AirDrop to Files, and
import it as above.

If your server needs a key, type it in the app on the phone: **Settings**, **API key**, **Save**. Keys are
never part of the build. **Test** in Settings lists the server's models.

## A build for one cloud provider

Give `setup` its OpenAI-compatible address, such as `https://api.openai.com/v1` or
`https://openrouter.ai/api/v1`, and the name of a model. To let `setup` try it, set the key first:

```bash
LLM_API_KEY=... npm run setup
```

## A model on your own computer

The phone needs an `https` address on the usual port 443 for it. [Tailscale](https://tailscale.com) gives
your computer one that only your own devices can reach. Install it on the computer and the phone, sign in
to the same account on both, and then:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:1234
npm run setup -- --url https://my-mac.my-tailnet.ts.net/v1
```

Use your server's port: 1234 for LM Studio, 8000 for vLLM, 8080 for llama.cpp. `tailscale serve status`
shows your address.

**Ollama** answers only requests addressed to localhost, so put the small proxy in between and keep it
running. It passes on only requests for the address from `setup`, and only listens on your computer.

```bash
npm run setup -- --url https://my-mac.my-tailnet.ts.net/v1 --model llama3.2 --no-test
npm run proxy -- 11434
tailscale serve --bg --https=443 http://127.0.0.1:8787
```

## Settings on the phone

The first page has switches for hands-free, the voice, the weather and the dark lens. The rest is under **Settings**:

| Setting | What it does |
|---|---|
| Endpoint, Model, API key | Your server. Ollama and cloud providers need a model name. |
| Speech language | What you speak, such as `en-US`. Translations are in this language. |
| Translate from | What others speak, such as `es-ES`, for "Translate" without a name. |
| System prompt | Keeps answers short enough for the lens. |
| Extra request JSON | Joins every request, such as `{"reasoning_effort":"low"}` for faster answers. |
| Voice model, Voice name | For **Voice: on**. |

## Privacy

RayNeo's app turns your speech into text; see RayNeo's privacy policy for where that happens. AskLens
sends that text to the server you set up and nowhere else. It has no analytics. Timers and the list stay on
the phone.

For the weather, it sends the phone's position, rounded to about a kilometer, to
[Open-Meteo](https://open-meteo.com) every half hour while it is open, and to the US National Weather Service
([weather.gov](https://www.weather.gov)) every three minutes. **Weather: off** on the phone page stops
both, and so does refusing the location.

Settings, with the API key, stay in the app's storage on the phone. With hands-free on, talk near the open mic is sent as a question;
press **Mute**, or
switch hands-free off on the phone page, if you do not want that.

## Workouts

Start one by voice, or with a button on the phone page. The lens shows distance, time, pace or speed, the climb, and your
trail with your direction up; there are no streets on it. **Voice: on** also reads out each mile or kilometer. Miles
go with the speech language `en-US`, kilometers with all others.

The position comes from the phone, and RayNeo gives it only while its app is open on the unlocked phone. The lens
says so when it stops. The trail stays on the phone and is gone when you close the workout or AskLens: nothing is saved.

## Live translation

RayNeo's speech recognition hears one language at a time, so AskLens has to know which one the others speak. It knows
the names Arabic, Chinese, Dutch, English, French, German, Hebrew, Hindi, Italian, Japanese, Korean, Polish,
Portuguese, Russian, Spanish, Turkish, Ukrainian and Vietnamese; for another one, set its tag in Settings. Which ones
RayNeo understands, and which scripts the lens can show, I have not tried.

While it translates, the mic hears only that language, so use the crown for **Pause** and **Close**. It pauses by
itself after five minutes without speech. What it hears goes to your model and is not kept. Tell people that you use
it. A model that thinks before it answers is slow here: turn that off in **Extra request JSON** if your server can.

## If something goes wrong

- **Do not rely on the weather warnings alone.** They need AskLens open, the phone's internet and its location, and
  can come late or not at all.
- **Can't reach the server.** Is it running, and is Tailscale connected on the phone? Open the address
  with `/models` at the end in the phone's browser.
- **HTTP 403 from Ollama.** The proxy is missing, see above.
- **No voice.** The phone plays nothing while it is locked. Many chat servers make no speech, or need another
  voice model or name.
- **The glasses lost the phone.** Tap to resume in the RayNeo app on the phone. While its page there is not open,
  AskLens also tries to come back by itself for 15 minutes, which the glasses often refuse. If the mic stays away
  afterwards, close AskLens and open it again.
- **The RayNeo app itself crashed.** This can happen after many questions. Closing it now and then clears it.

## Develop

```bash
npm run check   # types and RayNeo's own rules, after setup
npm test        # the real app with a simulated phone and server
SEEDS=30 npm test                                       # more random use
node test/live.mjs http://127.0.0.1:8000 my-model       # a real server
```

A build can reach up to 16 servers, and the weather takes two of them: add `--also api.groq.com` to `setup` for each further one.

`src/assistant.ts` runs a question from mic to answer, `src/handsFree.ts` the open mic, `src/chat.ts` the
LLM request, `src/home.ts` the timers and the list, `src/weather.ts` and `src/warnings.ts` the weather, `src/headWake.ts` the lift of the head,
`src/translate.ts` the translation, `src/workout.ts` with `src/gps.ts` and `src/map.ts` the workouts, `src/lensLink.ts` the way back after
a lost link, and `src/GlassesScene.ts` draws the lens.

[Notes for RayNeo iO developers](docs/rayneo-notes.md) has what I learned on real glasses, for any rApp.

## Licence

MIT for this code. RayNeo's SDK, `@rayneo/rapp-pack`, is not included: npm downloads it, and RayNeo's
terms apply to it.
