import type { EditorLanguage } from './ui-text'

/**
 * A step of a reply in the person's words: what the agent does and on what, such as "Schaut sich die Startseite an
 * (Handy)". Never a tool name; a tool this list does not know is said by what kind of thing it does.
 */
export function stepLabel(tool: string, input: unknown, language: EditorLanguage): string {
  const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const de = language === 'de'
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 60) : '')
  const quoted = (value: unknown) => (text(value) ? ` »${text(value)}«` : '')
  const page = (value: unknown) => {
    const name = text(value).replace(/^\/+|\/+$/g, '')
    if (!text(value)) return de ? 'eine Seite' : 'a page'
    if (!name || name === 'home' || name === 'index' || /^(?:en|de)$/.test(name)) return de ? 'die Startseite' : 'the home page'
    return de ? `die Seite »${name}«` : `the page “${name}”`
  }
  const width = (value: unknown, fallback: 'mobile' | 'desktop' | 'both') => {
    const shown = value === 'mobile' || value === 'desktop' || value === 'both' ? value : fallback
    if (shown === 'both') return de ? 'Handy und Desktop' : 'phone and desktop'
    return shown === 'mobile' ? (de ? 'Handy' : 'phone') : 'desktop'
  }
  const designFile = (value: unknown) => {
    const file = text(value)
    if (/tokens\.ya?ml$/.test(file)) return de ? 'die Farben und Schriften' : 'the colours and fonts'
    if (/nav\.ya?ml$/.test(file)) return de ? 'das Menü' : 'the menu'
    if (/labels\.ya?ml$/.test(file)) return de ? 'die Beschriftungen' : 'the labels'
    if (/brief\.md$/.test(file)) return de ? 'das Design-Briefing' : 'the design brief'
    if (/rules\.md$/.test(file)) return de ? 'die Regeln der Website' : 'the rules of the website'
    if (/shell\.njk$/.test(file)) return de ? 'Kopf und Fuß der Seiten' : 'the header and footer'
    if (/layouts\/([\w-]+)/.test(file)) return de ? `die Vorlage »${/layouts\/([\w-]+)/.exec(file)?.[1]}«` : `the template “${/layouts\/([\w-]+)/.exec(file)?.[1]}”`
    return de ? 'die Gestaltung' : 'the design'
  }
  const host = (value: unknown) => {
    try {
      return ` ${new URL(text(value)).host}`
    } catch {
      return quoted(value)
    }
  }
  const template = de ? `die Vorlage${quoted(record.name ?? record.layout)}` : `the template${quoted(record.name ?? record.layout)}`
  const section = de ? `den Abschnitt${quoted(record.name)}` : `the section${quoted(record.name)}`
  const say = (german: string, english: string) => (de ? german : english)

  switch (tool) {
    case 'preview_page':
      return say(`Schaut sich ${page(record.page)} an (${width(record.viewport, 'desktop')})`, `Looks at ${page(record.page)} (${width(record.viewport, 'desktop')})`)
    case 'check_page':
      return say(`Prüft ${page(record.page)} (${width(record.viewport, 'both')})`, `Checks ${page(record.page)} (${width(record.viewport, 'both')})`)
    case 'measure':
      return say(`Misst ${page(record.page)} nach`, `Measures ${page(record.page)}`)
    case 'check_design':
      return say('Prüft die Gestaltung', 'Checks the design')
    case 'check_site':
      return say('Prüft die ganze Website', 'Checks the whole website')
    case 'read_design':
      return say(`Liest ${designFile(record.path)}`, `Reads ${designFile(record.path)}`)
    case 'list_design':
      return say('Sieht nach, welche Gestaltung es gibt', 'Looks at what design there is')
    case 'edit_design':
    case 'write_design':
      return say(`Ändert ${designFile(record.path)}`, `Changes ${designFile(record.path)}`)
    case 'list_layouts':
      return say('Sieht sich die Vorlagen an', 'Looks at the templates')
    case 'read_layout':
      return say(`Liest ${template}`, `Reads ${template}`)
    case 'edit_layout':
    case 'write_layout':
    case 'replace_layout':
      return say(`Ändert ${template}`, `Changes ${template}`)
    case 'fork_layout':
      return say(`Legt eine neue Vorlage an${quoted(record.name)}`, `Makes a new template${quoted(record.name)}`)
    case 'delete_layout':
      return say(`Löscht ${template}`, `Deletes ${template}`)
    case 'list_sections':
      return say('Sieht sich die Abschnitte an', 'Looks at the sections')
    case 'read_section':
      return say(`Liest ${section}`, `Reads ${section}`)
    case 'edit_section':
    case 'write_section':
      return say(`Ändert ${section}`, `Changes ${section}`)
    case 'delete_section':
      return say(`Löscht ${section}`, `Deletes ${section}`)
    case 'site_map':
      return say('Sieht sich den Aufbau der Website an', 'Looks at how the website is built')
    case 'list_pages':
      return say('Sieht sich die Seiten an', 'Looks at the pages')
    case 'read_page':
      return say(`Liest ${page(record.slug)}`, `Reads ${page(record.slug)}`)
    case 'write_page':
      return say(`Schreibt ${page(record.slug)}`, `Writes ${page(record.slug)}`)
    case 'set_slot':
    case 'edit_slot':
      return say(`Ändert ${page(record.slug)}`, `Changes ${page(record.slug)}`)
    case 'delete_page':
      return say(`Löscht ${page(record.slug)}`, `Deletes ${page(record.slug)}`)
    case 'delete_pages':
      return say('Löscht Seiten', 'Deletes pages')
    case 'search_content':
      return say(`Sucht im Inhalt nach${quoted(record.query)}`, `Searches the content for${quoted(record.query)}`)
    case 'set_homepage_news':
      return say('Ändert die Neuigkeiten auf der Startseite', 'Changes the news on the home page')
    case 'list_events':
      return say('Sieht sich die Termine an', 'Looks at the events')
    case 'read_event':
      return say(`Liest den Termin${quoted(record.slug)}`, `Reads the event${quoted(record.slug)}`)
    case 'write_event':
      return say(`Schreibt den Termin${quoted(record.slug)}`, `Writes the event${quoted(record.slug)}`)
    case 'delete_event':
      return say(`Löscht den Termin${quoted(record.slug)}`, `Deletes the event${quoted(record.slug)}`)
    case 'list_places':
      return say('Sieht sich die Orte an', 'Looks at the places')
    case 'read_place':
      return say(`Liest den Ort${quoted(record.slug)}`, `Reads the place${quoted(record.slug)}`)
    case 'write_place':
      return say(`Schreibt den Ort${quoted(record.slug)}`, `Writes the place${quoted(record.slug)}`)
    case 'delete_place':
      return say(`Löscht den Ort${quoted(record.slug)}`, `Deletes the place${quoted(record.slug)}`)
    case 'list_pictures':
      return say('Sieht sich die Bilder an', 'Looks at the pictures')
    case 'read_picture':
    case 'look_at_picture':
    case 'svg_outline':
      return say('Sieht sich ein Bild an', 'Looks at a picture')
    case 'save_picture':
      return say('Speichert ein Bild', 'Saves a picture')
    case 'fit_picture':
      return say('Passt ein Bild an', 'Fits a picture')
    case 'edit_picture':
    case 'svg_edit':
    case 'svg_extract':
      return say('Bearbeitet ein Bild', 'Edits a picture')
    case 'discard_picture':
      return say('Entfernt ein Bild', 'Removes a picture')
    case 'allow_embed': {
      const host = hostOf(input)
      return host ? say(`Erlaubt Inhalte von ${host}`, `Allows content from ${host}`) : say('Erlaubt Inhalte einer anderen Website', 'Allows content from another site')
    }
    case 'set_asset':
      return say('Setzt ein Bild ein', 'Puts a picture in place')
    case 'set_picture_alt':
    case 'describe_pictures':
      return say('Beschreibt Bilder', 'Describes pictures')
    case 'write_svg':
    case 'render_graphic':
      return say('Zeichnet eine Grafik', 'Draws a graphic')
    case 'trace_picture':
      return say('Zeichnet ein Bild nach', 'Traces a picture')
    case 'generate_image':
      return say('Lässt ein Bild erzeugen', 'Has a picture made')
    case 'read_website':
    case 'read_page_text':
      return say(`Liest eine Website${host(record.url)}`, `Reads a website${host(record.url)}`)
    case 'inspect_website':
      return say(`Sieht sich eine Website an${host(record.url)}`, `Looks at a website${host(record.url)}`)
    case 'read_reference':
      return say('Liest eine gemerkte Website nach', 'Reads a saved website again')
    case 'save_reference':
      return say('Merkt sich eine Website', 'Saves a website for later')
    case 'import_pages':
      return say('Übernimmt Seiten', 'Brings pages over')
    case 'import_events':
      return say('Übernimmt Termine', 'Brings events over')
    case 'copy_menu':
      return say('Übernimmt das Menü', 'Brings the menu over')
    case 'add_font':
      return say(`Fügt eine Schrift hinzu${quoted(record.family ?? record.name)}`, `Adds a font${quoted(record.family ?? record.name)}`)
    case 'add_rule':
      return say('Merkt sich eine Regel für die Website', 'Notes a rule for the website')
    case 'list_changes':
      return say('Sieht sich die letzten Änderungen an', 'Looks at the last changes')
    case 'show_change':
      return say('Sieht sich eine frühere Änderung an', 'Looks at an earlier change')
    case 'read_result':
      return say('Liest ein früheres Ergebnis nach', 'Reads an earlier result again')
    case 'propose_setup':
      return say('Schlägt eine Einrichtung vor', 'Proposes a setup')
    case 'accept_setup':
      return say('Schließt die Einrichtung ab', 'Finishes the setup')
    default: {
      const words = tool.replaceAll('_', ' ')
      return words.charAt(0).toUpperCase() + words.slice(1)
    }
  }
}

function hostOf(input: unknown): string | undefined {
  const address = input && typeof input === 'object' ? (input as { address?: unknown }).address : undefined
  if (typeof address !== 'string') return undefined
  try {
    return new URL(/^[a-z]+:/i.test(address.trim()) ? address.trim() : `https://${address.trim()}`).hostname
  } catch {
    return undefined
  }
}
