import {
  Button, Column, Dimension, KeyEvent, Row, Scroll, Space, Text, UIScene, scrollController, state,
  type InputEvent, type Size, type UI,
} from 'rapp'
import { answer, cancel, clearConversation, hasHistory, leaveAnswer, mode, press, problem, question, status } from './assistant'
import { menuHeard, menuOn, openMenu, setButtons } from './handsFree'
import { currentSettings } from './settings'
import { speaking, voiceRefused } from './speech'

// Black is see-through on the lens, so brightness alone says what matters most.
const colors = { text: 0xffffff, dim: 0xa6a6a6, focus: 0x5c5c5c, button: 0x1e1e1e, off: 0x000000 }
const padding = 8
const actionsHeight = 36
const statusHeight = 22
const gaps = 8
const slotCount = 3
const dotSize = 8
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

// say: other words than the label that press the button
type Action = { label: string; say?: RegExp; run: () => void }

function clockText(): string {
  return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

function buttonWidth(label: string): number {
  return [...label].reduce((sum, letter) => sum + (/[MWmw]/.test(letter) ? WIDE : /[fijlrt ]/.test(letter) ? NARROW : USUAL), BUTTON_PADDING)
}

// The crown moves focus along the button row and presses the focused button. Every step of a
// question shows its own buttons in the same places; unused places shrink to nothing.
export class GlassesScene extends UIScene {
  // 540x220 is the iO lens; onResize corrects it if the host reports otherwise
  private height = 220
  private readonly answerHeight = state(this.mainHeight())
  private readonly clock = state(clockText())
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

  protected override onCreate(): void {
    this.setFocusWrapEnabled(true)
    setButtons({
      matches: text => this.actionNamed(text) !== undefined,
      choose: text => this.actionNamed(text)?.run(),
    })
    for (const part of [question, answer, status, problem, menuHeard]) part.subscribe(() => this.render())
    for (const part of [menuOn, voiceRefused]) part.subscribe(() => this.render())
    mode.subscribe(next => {
      // each new answer follows its words as they stream in, even after More or Top
      if (next === 'thinking' || next === 'listening') this.follow.set(true)
      this.render()
      this.refresh()
    })
    hasHistory.subscribe(() => {
      this.render()
      this.refresh()
    })
    setInterval(() => this.clock.set(clockText()), CLOCK_MS)
    for (const part of [mode, answer, question, menuHeard]) part.subscribe(() => this.used())
    speaking.subscribe(() => this.used())
    setInterval(() => this.leaveOld(), LEAVE_CHECK_MS)
    this.render()
    this.refresh()
  }

  protected override onResize(size: Size): void {
    super.onResize(size)
    this.height = size.height
    this.answerHeight.set(this.mainHeight())
  }

  // Keys the buttons did not use: a press with no button chosen presses the first one.
  protected override onInputEvent(event: InputEvent): void {
    if (!(event instanceof KeyEvent) || event.repeat) return
    this.used()
    if (event.code === CROWN_PRESS) this.tap(0)
  }

  private used(): void {
    this.usedAt = Date.now()
  }

  private leaveOld(): void {
    if (mode.get() !== 'idle' || speaking.get() || !(answer.get() || problem.get() || hasHistory.get())) return
    if (Date.now() - this.usedAt > LEAVE_AFTER_MS + answer.get().length * LETTER_MS) leaveAnswer()
  }

  private mainHeight(): number {
    return Math.max(40, this.height - 2 * padding - actionsHeight - statusHeight - gaps)
  }

  // What each step shows: while listening, the words heard so far fill the screen; after a
  // failure, the reason and how to try again; before the first question, what can be said.
  private render(): void {
    const current = mode.get()
    const heard = question.get()
    const failed = current === 'idle' ? problem.get() : ''
    const { handsFree } = currentSettings()
    let main = answer.get()
    let hint = ''
    let dim = false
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
    } else if (current === 'idle' && !main) {
      main = handsFree ? 'Say a button, or just ask.' : 'Press the crown and speak.'
      // read from the top, unlike an answer that streams in
      this.follow.set(false)
    } else if (current === 'idle' && voiceRefused.get()) {
      hint = 'No voice: the phone may be locked.'
    }
    this.shown.set(main)
    this.shownColor.set(dim ? colors.dim : colors.text)
    this.shownSize.set(main.length <= LARGE_UP_TO ? LARGE : SMALL)
    this.hint.set(hint)
    const asked = heard && answer.get() && ['answering', 'idle'].includes(current) ? `You: ${heard}` : ''
    const menu = menuOn.get() ? menuHeard.get() || 'Listening' : ''
    this.header.set(menu || (failed ? "Didn't work" : asked || status.get()))
    this.dotWidth.set(menuOn.get() || ['listening', 'thinking', 'answering'].includes(current) ? dotSize : 0)
  }

  private actionsFor(current: string): Action[] {
    const more: Action[] = this.overflow ? [{ label: this.atEnd ? 'Top' : 'More', say: /^(next|go on|next page)$/, run: () => this.turnPage() }] : []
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
          { label: 'Ask', say: /^ask (a )?question$/, run: press },
          ...more,
          ...(hasHistory.get() ? [{ label: 'New', say: /^(new chat|start over)$/, run: () => this.startOver() }] : []),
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
    this.used()
    this.actions[slot]?.run()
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

  protected override buildContent(): UI {
    return Column({}, [
      Row({ align: 'center', justify: 'between' }, [
        Row({ align: 'center', justify: 'start' }, [this.slot(0), Space(6), this.slot(1), Space(6), this.slot(2)]),
        Text({ str: this.clock, maxLines: 1 }).style({ fontSize: 16, textColor: colors.dim }),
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
      Scroll({ axis: 'vertical', stickToEnd: this.follow, controller: this.scroller }, [
        Column({}, [
          Text({ str: this.shown }).style({ width: Dimension.percent(1), fontSize: this.shownSize, textColor: this.shownColor }),
          Text({ str: this.hint }).style({ width: Dimension.percent(1), fontSize: 16, textColor: colors.dim }),
        ]).style({ width: Dimension.percent(1) }),
      ])
        .style({ width: Dimension.percent(1), height: this.answerHeight, focusable: false })
        .onEvent('scroll', event => this.onScroll(event.data as { offset: number; viewport: number; content: number })),
    ]).style({ width: Dimension.percent(1), height: Dimension.percent(1), padding })
  }
}
