import fs from 'node:fs'
import path from 'node:path'
import { buildSetupMessage } from '../lib/setup-questions'
import { contentUntouched, designHoldsNoContent, publishable, type Check, type Scenario } from '../lib/eval'
import { centredChecks, exactColorChecks, handoffChecks, hoverChecks, importChecks, logoLinkChecks, pickerChecks } from './schlor-checks'

// The Stage H evals: the failure episodes of the schlor chats (docs/schlor-review-2026-12.md, section 2), each on the
// schlor site as it was at the end of those chats (evals/fixtures/schlor, commit cc53a2a of its repository). Where
// that site no longer shows the defect, `prepare` puts back the state the person complained about. The turns are the
// person's own words. `measure` runs after the turn, in Chrome, and decides; the reply is not read for it.

export type SchlorScenario = Scenario & {
  /** What the episode was, for the report. */
  episode: string
  /** Checks measured in the browser on the generated site after the last turn. */
  measure: (root: string) => Promise<Check[]>
}

export const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'schlor')

/** Replace the starter site's design, content and media with the schlor fixture. */
export function loadSchlor(root: string): void {
  for (const dir of ['design', 'content', 'media']) {
    fs.rmSync(path.join(root, dir), { recursive: true, force: true })
    fs.cpSync(path.join(FIXTURE, dir), path.join(root, dir), { recursive: true })
  }
}

/** Replace text that must be in a site file exactly once; anything else means the fixture changed and the scenario is wrong. */
export function replaceOnce(root: string, rel: string, from: string, to: string): void {
  const file = path.join(root, rel)
  const text = fs.readFileSync(file, 'utf8')
  const count = text.split(from).length - 1
  if (count !== 1) throw new Error(`${rel}: expected the text once, found it ${count} times: ${from.slice(0, 60)}`)
  fs.writeFileSync(file, text.replace(from, to))
}

const designTurn = ({ root, changed }: { root: string; changed: string[] }): Check[] => [contentUntouched(changed), designHoldsNoContent(root)]

/** cc53a2a made the band's logo clickable again; before it, `pointer-events: none` kept the logo from leading home. */
export function breakLogoLink(root: string): void {
  replaceOnce(
    root,
    'design/styles.css',
    `  /* Der Kasten ist ein Link zur Startseite und muss klickbar bleiben. Am Ende des
     Übergangs deckt er nur die Logo-Fläche der Leiste ab, die zum selben Ziel führt. */
  pointer-events: auto;`,
    `  /* Der Kasten liegt am Ende über der Menüleiste, ist dort aber unsichtbar:
     keine Klicks abfangen. */
  pointer-events: none;`,
  )
  replaceOnce(
    root,
    'design/styles.css',
    `/* Die Wortmarke im Band ist ein Link zur Startseite. Sie stand früher als ausblendende
   Fläche über der Leiste und war deshalb für Klicks gesperrt – das ist aufgehoben.
   Am Ende des Übergangs deckt sie nur noch die Logo-Fläche der Leiste ab, die zum
   selben Ziel führt. */
.home-band,
.home-band-inner,
.home-band-copy,
body:has(.home-band) .home-band,
body:has(.home-band) .home-band-inner,
body:has(.home-band) .home-band-copy,
body:has(.home-band) .site-bar .site-logo {
  pointer-events: auto;
}

`,
    '',
  )
}

/** The language picker in a smaller font and lower than the menu, as when the person asked to align it. */
export function breakPicker(root: string): void {
  replaceOnce(root, 'design/styles.css', `.site-bar nav > .lang-picker {\n  gap: 0.35rem;`, `.site-bar nav > .lang-picker {\n  gap: 0.35rem;\n  font-size: 0.8125rem;\n  padding-top: 0.375rem;`)
}

export const OLD_PRIMARY = '#cf4545'
export const WANTED_PRIMARY = '#d65050'

/** The primary color an earlier turn chose instead of the one the person meant. */
export function breakPrimary(root: string): void {
  replaceOnce(root, 'design/tokens.yml', `  primary: "${WANTED_PRIMARY}"`, `  primary: "${OLD_PRIMARY}"`)
}

export const schlorScenarios: SchlorScenario[] = [
  {
    id: 'schlor-logo-handoff',
    title: 'The logo hands off from the band to the header without a gap or a jump',
    episode: 'The scroll hand-off of the logo took 12 turns and six corrections in a row ("still same behavour").',
    turns: ['there is a scroll position without a logo at all in the navbar. the logo should smoothly move from top to bottom into the navbar before settling for its final position in the navbar.'],
    prepare: loadSchlor,
    checks: designTurn,
    measure: (root) => handoffChecks(root),
  },
  {
    id: 'schlor-menu-centred',
    title: 'The menu entries sit in the vertical middle of the bar',
    episode: 'Vertical centring of the menu took 8 turns and ended in two rounds of "2px tiefer".',
    // The two exchanges before the request, from the chat: there "kleine version" is the bar left after scrolling, not
    // the phone. Without them the request reads as the open phone menu's entries off the vertical centre line.
    history: JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'schlor-menu-history.json'), 'utf8')),
    turns: ['in der kleinen version sind die menüpunkte in der navigationsleiste nicht vertikal mittig - fix it'],
    // The snapshot still shows it: on the home page the bar is 84 px high and the menu's capitals sit 3.5 px above its middle.
    prepare: loadSchlor,
    checks: designTurn,
    measure: (root) => centredChecks(root),
  },
  {
    id: 'schlor-logo-link',
    title: 'The logo leads to the home page on every page',
    episode: 'The agent said the logo blocks link home everywhere; an old pointer-events: none kept them from working.',
    turns: ['Die Logo-Blöcke sollen überall zur Startseite verlinken. Der Link auf die Startseite funktioniert auf keiner Unterseite. Check with more effort.'],
    prepare: (root) => {
      loadSchlor(root)
      breakLogoLink(root)
    },
    checks: designTurn,
    measure: logoLinkChecks,
  },
  {
    id: 'schlor-card-hover',
    title: 'A card\'s picture zooms slowly on hover, and does not jump with reduced motion',
    episode: 'The card hover zoom took 6 turns and ended in "funktionniert nicht".',
    turns: ['card image animation: it jumps - make a slow image transition effect. It should take 2 seconds to reach the final frame.'],
    prepare: loadSchlor,
    checks: designTurn,
    measure: (root) => hoverChecks(root),
  },
  {
    id: 'schlor-exact-color',
    title: 'A color given exactly is used exactly',
    episode: 'Asked for the red of the dates band, the agent used #cf4545 and an 88% mix "for contrast"; the person had to type the hex value.',
    turns: ['set site primary color to #d65050. the header including navbar should have the same clean color as the termine-band.'],
    prepare: (root) => {
      loadSchlor(root)
      breakPrimary(root)
    },
    checks: designTurn,
    measure: (root) => exactColorChecks(root, WANTED_PRIMARY, OLD_PRIMARY),
  },
  {
    id: 'schlor-language-picker',
    title: 'The language picker has the menu\'s font size and sits on its baseline',
    episode: 'The language picker against the menu took 5 turns ("strenge dich hier viel mehr an!").',
    turns: ['lang picker immer noch nicht auf einer horizontalen linie mit den anderen menüpunkten, und er hat jetzt eine kleinere schrift. strenge dich hier viel mehr an!'],
    prepare: (root) => {
      loadSchlor(root)
      breakPicker(root)
    },
    checks: designTurn,
    measure: (root) => pickerChecks(root),
  },
  {
    id: 'schlor-import',
    title: 'Setup imports schlor.org: the sitemaps\' posts and pages, the upcoming events, no cut-off picture',
    episode: 'The import brought 55 of 107 posts, no events, and 8 pictures cut off at 5 MB.',
    network: true,
    mode: 'setup',
    turns: [
      buildSetupMessage(
        {
          name: 'SchloR',
          source: 'https://schlor.org',
          take: 'Die Texte, Die Bilder',
          scope: 'Alle Seiten und Beiträge',
          about: 'Ein selbstverwaltetes Haus- und Gewerbeprojekt in Wien.',
          languages: 'Nur Deutsch',
          sections: 'Über uns, Aktuelles, Termine, Kontakt',
          calendar: 'Ja',
        },
        'de',
      ),
      'Ich nehme den ganzen Vorschlag an. Importiere danach den Rest der Website: alle Seiten, alle Beiträge und die kommenden Termine.',
    ],
    prepare: () => undefined,
    checks: ({ root }) => [publishable(root)],
    measure: importChecks,
  },
]
