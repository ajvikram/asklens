import {
  Button, Column, Dimension, IMUEvent, KeyEvent, Row, Scroll, Space, Text, UIScene, scrollController, state,
  type InputEvent, type Size, type UI,
} from 'rapp'
import { answer, cancel, clearConversation, fromTop, hasHistory, leaveAnswer, mode, press, problem, question, status } from './assistant'
import { closeMenu, menuHeard, menuOn, mute, muted, openMenu, setButtons, unmute } from './handsFree'
import { initHeadWake, moved, watchHead } from './headWake'
import { alarm, dismissAlarm, timersLine, todoLine } from './home'
import { MAP_WIDTH, MapView, mapOn } from './map'
import type { Action, Page } from './page'
import { currentSettings } from './settings'
import { speaking, stopSpeaking, voiceRefused } from './speech'
import { translatePage } from './translate'
import { warningLine, weather } from './weather'
import { workoutPage } from './workout'

// Black is see-through on the lens, so brightness alone says what matters most.
const colors = { text: 0xffffff, dim: 0xa6a6a6, focus: 0x5c5c5c, button: 0x1e1e1e, off: 0x000000 }
const padding = 8
const actionsHeight = 36
const statusHeight = 22
const gaps = 8
const slotCount = 5
const dotSize = 8
// the left part of the home screen, as wide as 12:44 PM
const homeClockWidth = 158
const homeGap = 14
// A button is as wide as its word. The glasses keep about 12 free on each side of a label and wrap one
// that does not fit, so this leaves some room to spare.
const BUTTON_PADDING = 40
const NARROW = 6
const USUAL = 10
const WIDE = 16
// an answer starts large and gets smaller once as it grows
const LARGE_UP_TO = 110
const LARGE = 25
const SMALL = 22
// The crown can deliver one push as two presses.
const PRESS_GAP_MS = 400
// More keeps the last line of one page at the top of the next
const PAGE_OVERLAP = 24
const CROWN_PRESS = 13
const CLOCK_MS = 15_000
// An answer or error that nobody uses gives way to the start screen after a minute, and a little more
// for each letter to read.
const LEAVE_AFTER_MS = 60_000
const LETTER_MS = 60
const LEAVE_CHECK_MS = 5000
// with Dark lens on, the home screen goes dark this long after its last use
const DARK_AFTER_MS = 20_000

// ends what the last page listened to: after a lost link a new page takes its place
let stops: (() => void)[] = []

function clockText(): string {
  return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

function dateText(): string {
  return new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

function buttonWidth(label: string): number {
  return [...label].reduce((sum, letter) => sum + (/[MWmw]/.test(letter) ? WIDE : /[fijlrt ]/.test(letter) ? NARROW : USUAL), BUTTON_PADDING)
}

// The crown moves focus along the button row and presses the focused button. Every step of a
// question shows its own buttons in the same places; unused places shrink to nothing.
export class GlassesScene extends UIScene {
  // 540x220 is the iO lens; onResize corrects it if the host reports otherwise
  private height = 220
  private readonly homeWidth = state(540 - 2 * padding - homeClockWidth - homeGap)
  private width = 540
  private readonly answerHeight = state(this.mainHeight())
  private readonly textWidth = state(540 - 2 * padding)
  private readonly mapShown = state(false)
  private readonly clock = state(clockText())
  private readonly date = state(dateText())
  // the small clock in the corner, for when the home screen is away
  private readonly topClock = state('')
  // the home screen and the text take turns in the same place
  private readonly homeHeight = state(0)
  private readonly homeLight = state(0)
  private readonly homeTitle = state('')
  private readonly homeRest = state('')
  // keep the newest streamed words in view while the answer grows
  private readonly follow = state(true)
  private readonly page = state('')
  private readonly header = state('')
  // a pulsing dot while the glasses listen or wait for an answer
  private readonly dotWidth = state(0)
  private readonly shown = state('')
  private readonly shownColor = state(colors.text)
  private readonly shownSize = state(SMALL)
  private readonly hint = state('')
  private readonly scroller = scrollController()
  private readonly labels = Array.from({ length: slotCount }, () => state(''))
  private readonly widths = Array.from({ length: slotCount }, () => state(0))
  private readonly boxes = Array.from({ length: slotCount }, () => state(colors.off))
  private readonly usable = Array.from({ length: slotCount }, () => state(false))
  private actions: Action[] = []
  private overflow = false
  private atEnd = true
  private viewport = 0
  private lastPress = 0
  private usedAt = Date.now()
  private busyAt = 0
  private readonly light = state(1)

  protected override onCreate(): void {
    for (const stop of stops) stop()
    stops = []
    this.setFocusWrapEnabled(true)
    setButtons({
      matches: text => this.actionNamed(text) !== undefined,
      choose: text => this.actionNamed(text)?.run(),
    })
    for (const part of [question, answer, status, problem, menuHeard, muted]) this.on(part, () => this.render())
    for (const part of [menuOn, voiceRefused]) this.on(part, () => this.render())
    for (const part of [timersLine, todoLine, warningLine]) this.on(part, () => this.render())
    this.on(alarm, () => {
      this.render()
      this.refresh()
    })
    this.on(mode, () => {
      const next = mode.get()
      // each new answer follows its words as they stream in, even after More or Top
      if (next === 'thinking' || next === 'listening') this.follow.set(true)
      this.render()
      this.refresh()
    })
    this.on(translatePage, () => {
      this.used()
      this.render()
      this.refresh()
    })
    // the page behind an answer comes back with its own buttons
    for (const part of [answer, problem]) this.on(part, () => { if (!part.get()) this.refresh() })
    this.on(workoutPage, () => {
      this.render()
      this.refresh()
    })
    this.on(mapOn, () => this.render())
    this.on(fromTop, () => this.follow.set(!fromTop.get()))
    this.on(hasHistory, () => {
      this.render()
      this.refresh()
    })
    this.every(() => this.tellTime(), CLOCK_MS)
    for (const part of [mode, answer, question, menuHeard, alarm]) this.on(part, () => this.used())
    this.on(speaking, () => this.used())
    initHeadWake(() => this.used())
    this.used()
    for (const part of [speaking, menuOn, muted]) this.on(part, () => this.refresh())
    this.every(() => this.leaveOld(), LEAVE_CHECK_MS)
    this.every(() => this.goDark(), LEAVE_CHECK_MS)
    this.render()
    this.refresh()
  }

  private on(part: { subscribe(run: () => void): () => void }, run: () => void): void {
    stops.push(part.subscribe(run))
  }

  private every(run: () => void, ms: number): void {
    const timer = setInterval(run, ms)
    stops.push(() => clearInterval(timer))
  }

  protected override onResize(size: Size): void {
    super.onResize(size)
    this.height = size.height
    this.width = size.width
    this.homeWidth.set(size.width - 2 * padding - homeClockWidth - homeGap)
    this.render()
  }

  // Keys the buttons did not use: a press with no button chosen presses the first one.
  protected override onInputEvent(event: InputEvent): void {
    if (event instanceof IMUEvent) return moved(event.accelerometer)
    if (!(event instanceof KeyEvent) || event.repeat) return
    if (event.code === CROWN_PRESS) this.tap(0)
    else this.used()
  }

  private used(): void {
    this.usedAt = Date.now()
    this.light.set(1)
    watchHead(false)
  }

  private isDark(): boolean {
    return this.light.get() === 0
  }

  private goDark(): void {
    const { darkLens } = currentSettings()
    if (this.isDark()) {
      // switched off on the phone
      if (!darkLens) this.used()
      return
    }
    const resting = this.homeHeight.get() > 0 && !menuOn.get() && !speaking.get() && !alarm.get()
    if (!resting) this.busyAt = Date.now()
    if (!darkLens || Date.now() - Math.max(this.usedAt, this.busyAt) < DARK_AFTER_MS) return
    this.light.set(0)
    watchHead(true)
  }

  private leaveOld(): void {
    if (mode.get() !== 'idle' || speaking.get() || !(answer.get() || problem.get() || hasHistory.get())) return
    if (Date.now() - this.usedAt > LEAVE_AFTER_MS + answer.get().length * LETTER_MS) leaveAnswer()
  }

  private mainHeight(): number {
    return Math.max(40, this.height - 2 * padding - actionsHeight - statusHeight - gaps)
  }

  private tellTime(): void {
    this.clock.set(clockText())
    this.date.set(dateText())
    this.topClock.set(this.homeHeight.get() ? '' : clockText())
  }

  // Shows either the home screen or the text, never both.
  private place(home: boolean): void {
    this.homeHeight.set(home ? this.mainHeight() : 0)
    this.homeLight.set(home ? 1 : 0)
    this.answerHeight.set(home ? 0 : this.mainHeight())
    this.tellTime()
  }

  // A timer comes first, then the list, and with neither, what can be said.
  private fillHome(handsFree: boolean): void {
    const todo = todoLine.get()
    const help = handsFree ? 'Try "Set a timer for 5 minutes" or "Add milk to my list".' : 'It answers questions, sets timers and keeps a list.'
    this.homeTitle.set(alarm.get() || timersLine.get() || (todo ? 'To do' : handsFree ? 'Just ask.' : 'Press the crown and speak.'))
    this.homeRest.set(todo || help)
  }

  // What takes the place of the home screen, if anything does.
  private openPage(): Page | undefined {
    return mode.get() === 'idle' && !answer.get() && !problem.get() ? translatePage.get() ?? workoutPage.get() : undefined
  }

  // What each step shows: while listening, the words heard so far fill the screen; after a
  // failure, the reason and how to try again; with nothing to show, the home screen.
  private render(): void {
    const current = mode.get()
    const heard = question.get()
    const failed = current === 'idle' ? problem.get() : ''
    const page = this.openPage()
    const { handsFree } = currentSettings()
    let main = answer.get()
    let hint = ''
    let dim = false
    let home = false
    if (current === 'starting') {
      main = 'Starting the mic...'
      dim = true
    } else if (current === 'listening') {
      main = heard || 'Listening...'
      dim = !heard
      hint = handsFree ? 'It sends when you stop talking.' : 'Press Send when you are done.'
    } else if (current === 'thinking' && !main) {
      main = heard || 'One moment...'
      dim = true
    } else if (failed) {
      main = failed
      hint = 'Press Ask to try again.'
    } else if (page) {
      main = page.text
      hint = page.hint
    } else if (current === 'idle' && !main) {
      home = true
      this.fillHome(handsFree && !muted.get())
    } else if (current === 'idle' && voiceRefused.get()) {
      hint = 'No voice: the phone may be locked.'
    }
    this.place(home)
    const map = page !== undefined && page === workoutPage.get() && mapOn.get()
    this.textWidth.set(this.width - 2 * padding - (map ? MAP_WIDTH : 0))
    this.mapShown.set(map)
    this.shown.set(main)
    this.shownColor.set(dim ? colors.dim : colors.text)
    this.shownSize.set(main.length <= LARGE_UP_TO ? LARGE : SMALL)
    this.hint.set(hint)
    const asked = heard && answer.get() && ['answering', 'idle'].includes(current) ? `You: ${heard}` : ''
    const plain = muted.get() ? 'Muted' : 'Ready'
    // with nothing else to say there, the home screen has room for a weather warning
    const calm = (home && warningLine.get()) ? [muted.get() ? 'Muted' : '', warningLine.get()].filter(Boolean).join('. ') : plain
    const rest = status.get() === 'Ready' ? calm : status.get()
    const menu = menuOn.get() ? menuHeard.get() || 'Listening' : ''
    // the home screen shows a finished timer itself
    this.header.set((home ? '' : alarm.get()) || menu || page?.title || (failed ? "Didn't work" : asked || rest))
    this.dotWidth.set(menuOn.get() || ['listening', 'thinking', 'answering'].includes(current) ? dotSize : 0)
  }

  private actionsFor(current: string): Action[] {
    const more: Action[] = this.overflow ? [{ label: this.atEnd ? 'Top' : 'More', say: /^(next|go on|next page)$/, run: () => this.turnPage() }] : []
    const finished: Action[] = alarm.get() ? [{ label: 'OK', say: /^(okay|stop|dismiss)$/, run: dismissAlarm }] : []
    const stop: Action = { label: 'Stop', run: () => this.hush() }
    const mic: Action[] = !currentSettings().handsFree || speaking.get() ? []
      : muted.get() ? [{ label: 'Unmute', run: unmute }]
      : menuOn.get() ? [{ label: 'Mute', run: mute }] : []
    const page = this.openPage()
    if (page) return [...finished, ...page.actions, ...more]
    switch (current) {
      case 'starting':
        return [{ label: 'Cancel', run: cancel }]
      case 'listening':
        return [{ label: 'Send', run: press }, { label: 'Cancel', run: cancel }]
      case 'thinking':
      case 'answering':
        return [{ label: 'Stop', run: cancel }, ...more]
      default:
        return [
          ...finished,
          // while an answer is read aloud, Stop stays where it was as the answer came in
          speaking.get() ? stop : { label: 'Ask', say: /^ask (a )?question$/, run: press },
          ...more,
          // a workout goes on behind the answer
          ...(workoutPage.get() && (answer.get() || problem.get()) ? [{ label: 'Back', say: /^go back$/, run: leaveAnswer }] : []),
          ...(hasHistory.get() ? [{ label: 'New', say: /^(new chat|start over)$/, run: () => this.startOver() }] : []),
          // last, so that no other button moves when the mic closes by itself
          ...mic,
        ]
    }
  }

  private refresh(): void {
    this.actions = this.actionsFor(mode.get())
    for (let i = 0; i < slotCount; i++) {
      const action = this.actions[i]
      this.labels[i].set(action?.label ?? '')
      this.widths[i].set(action ? buttonWidth(action.label) : 0)
      this.usable[i].set(action !== undefined)
      this.boxes[i].set(action ? colors.button : colors.off)
    }
  }

  // Ends the voice and closes the mic.
  private hush(): void {
    closeMenu()
    stopSpeaking()
  }

  private startOver(): void {
    clearConversation()
    openMenu()
  }

  private actionNamed(text: string): Action | undefined {
    const said = text.toLowerCase().replace(/[^a-z ]/g, '').trim().replace(/^(please|press|tap|choose|select) /, '')
    return this.actions.find(a => a.label.toLowerCase() === said || a.say?.test(said))
  }

  private tap(slot: number): void {
    const now = Date.now()
    if (now - this.lastPress < PRESS_GAP_MS) return
    this.lastPress = now
    const dark = this.isDark()
    this.used()
    // a press that lights the lens does nothing else
    if (!dark) this.actions[slot]?.run()
  }

  // More moves one screen down; at the end, Top goes back to the start.
  private turnPage(): void {
    this.follow.set(false)
    if (this.atEnd) this.scroller.scrollTo(0)
    else this.scroller.scrollBy(Math.max(20, this.viewport - PAGE_OVERLAP))
    if (mode.get() === 'idle') openMenu()
  }

  private onScroll(position: { offset: number; viewport: number; content: number }): void {
    this.viewport = position.viewport
    const overflow = position.content > position.viewport + 2
    const atEnd = position.offset + position.viewport >= position.content - 2
    const step = Math.max(20, position.viewport - PAGE_OVERLAP)
    const pages = overflow ? Math.ceil((position.content - position.viewport) / step) + 1 : 1
    const at = atEnd ? pages : Math.min(pages, Math.floor(position.offset / step) + 1)
    this.page.set(pages > 1 ? `${at}/${pages}` : '')
    if (overflow === this.overflow && atEnd === this.atEnd) return
    this.overflow = overflow
    this.atEnd = atEnd
    this.refresh()
  }

  private slot(i: number): UI {
    return Button({ label: this.labels[i] })
      .design({ kind: 'secondary' })
      .style({
        width: this.widths[i],
        height: actionsHeight - 2,
        borderRadius: 17,
        fontSize: 17,
        textColor: colors.text,
        // the lens is one colour, so focus shows as a brighter box behind the label
        backgroundColor: { normal: this.boxes[i], focused: colors.focus },
        focusable: this.usable[i],
      })
      .onClick(() => this.tap(i))
  }

  private home(): UI {
    return Row({ align: 'start', justify: 'start' }, [
      Column({}, [
        Text({ str: this.clock, maxLines: 1 }).style({ width: homeClockWidth, fontSize: 34, textColor: colors.text }),
        Text({ str: this.date, maxLines: 1 }).style({ width: homeClockWidth, fontSize: 17, textColor: colors.text }),
        Space(4),
        Text({ str: weather, maxLines: 2 }).style({ width: homeClockWidth, fontSize: 16, textColor: colors.dim }),
      ]).style({ width: homeClockWidth }),
      Space(homeGap),
      Column({}, [
        Text({ str: this.homeTitle, maxLines: 2 }).style({ width: Dimension.percent(1), fontSize: 24, textColor: colors.text }),
        Space(4),
        Text({ str: this.homeRest, maxLines: 3 }).style({ width: Dimension.percent(1), fontSize: 17, textColor: colors.dim }),
      ]).style({ width: this.homeWidth }),
    ]).style({ width: Dimension.percent(1), height: this.homeHeight, opacity: this.homeLight })
  }

  protected override buildContent(): UI {
    return Column({}, [
      Row({ align: 'center', justify: 'between' }, [
        Row({ align: 'center', justify: 'start' }, [
          this.slot(0), Space(6), this.slot(1), Space(6), this.slot(2), Space(6), this.slot(3), Space(6), this.slot(4),
        ]),
        Text({ str: this.topClock, maxLines: 1 }).style({ fontSize: 16, textColor: colors.dim }),
      ]).style({ width: Dimension.percent(1), height: actionsHeight }),
      Space(4),
      Row({ align: 'center', justify: 'between' }, [
        Row({ align: 'center', justify: 'start' }, [
          Row({}, [])
            .style({ width: this.dotWidth, height: dotSize, borderRadius: dotSize / 2, backgroundColor: colors.text })
            .animate({ opacity: { from: 1, to: 0.2 } }, { duration: 600, easing: 'easeInOut', iterations: 'infinite', alternate: true }),
          Space(6),
          Text({ str: this.header, maxLines: 1 }).style({ width: 430, fontSize: 16, textColor: colors.dim }),
        ]),
        Text({ str: this.page, maxLines: 1 }).style({ fontSize: 15, textColor: colors.dim }),
      ]).style({ width: Dimension.percent(1), height: statusHeight }),
      Space(4),
      this.home(),
      Row({}, [
        Scroll({ axis: 'vertical', stickToEnd: this.follow, controller: this.scroller }, [
          Column({}, [
            Text({ str: this.shown }).style({ width: Dimension.percent(1), fontSize: this.shownSize, textColor: this.shownColor }),
            Text({ str: this.hint }).style({ width: Dimension.percent(1), fontSize: 16, textColor: colors.dim }),
          ]).style({ width: Dimension.percent(1) }),
        ])
          .style({ width: this.textWidth, height: this.answerHeight, focusable: false })
          .onEvent('scroll', event => this.onScroll(event.data as { offset: number; viewport: number; content: number })),
        // made only when shown: the glasses refuse a drawing without a size, and the app would not start
        this.mapShown.get() ? MapView(this.mainHeight()) : Space(0),
      ]).style({ width: Dimension.percent(1), height: this.answerHeight }),
    ]).style({ width: Dimension.percent(1), height: Dimension.percent(1), padding, opacity: this.light })
  }
}
