# Review of the schlor site and its chats (December 2026)

Two people built the schlor site with draftpunk over three days in October 2026: one set it up and imported schlor.org, and a colleague then refined the design in a chat of his own. This review reads what they left behind and asks four questions: is the site still organized after so many requests, where did getting things done get stuck, did the import work, and what do other tools do. The decisions that came out of it are in [Stage H of the harness plan](agent-harness-plan.md#stage-h-what-the-schlor-chats-showed) and in ADRs 0024 to 0030.

What was read:
- The chat database of the instance: two chats (the setup chat, 111 person turns; the colleague's chat, 109 turns), 1,383 model steps, all on `deepseek-flash`.
- The site's git repository: 254 commits (185 by the editor during setup and import, 53 by the colleague, 15 by the setup person), the content, the design and 142 MB of media.
- The live schlor.org and its sitemaps, about 30 requests.
- Public documentation of other AI website builders and of agent harnesses (sources at the end).

Numbers come from read-only scripts over the database and the repository. Quotes are the people's own words, shortened.

## Summary

| Question | Answer |
|---|---|
| Is the site organized? | Half. Content and design stayed apart, and colors stayed tokens. The stylesheet only grew, the design brief contradicts the code, and scripts and styles were copied instead of shared. About 4.5 of 10. |
| Where did work get stuck? | 26% and 28% of person turns were corrections or repeats. The agent said something was done about 22 times when it was not. The causes: it could not see scroll, hover or motion, could not measure, and changed things the person did not ask about. |
| Did the import work? | Not well, about 4 of 10. The text that arrived is faithful, but half of the posts and all events are missing, pages built with a page builder lost sections, 8 pictures are cut off, and no redirects were written. |
| What do others do? | They separate a check that something changed from a judgement whether it is right, they let a person point at an element before asking, and they enforce a design system by refusing and retrying. |

## 1. Is the site still organized?

### What held up

- **Content and design stayed apart.** None of the 22 layouts or the shell holds a visible word, a page name, a picture address, an inline style or an event handler. The guard did its job.
- **Colors are tokens.** There is no hex value in a template or a layout's styles, and the Tailwind classes use token names only.
- **Pages are data.** The 82 pages have no HTML blobs, no `class=` and no iframes. The bespoke pages use typed slots well (the directions page has lines and stops, the funding page has questions and answers). No internal link is broken.
- **Every mistake could be taken back.** Undo and restore worked: a six-commit detour (an alert dialog as an easter egg) is gone without a trace.
- **Accessibility survived.** Reduced-motion fallbacks, a fallback for browsers without scroll timelines, contrast reasoning in the comments, and alt text filled from 231 picture descriptions.

### What went to slop

**The stylesheet only grows.** `design/styles.css` changed in 111 of 254 commits and went from 2.5 KB to 42.8 KB (1,420 lines): 1,877 lines added, 457 removed. Five generations of the scroll animation of the banner and logo are stacked on each other, and only the last one wins:
- `--band-h` is defined 9 times (20rem, 11rem, 7.8rem, 12rem, 12.75rem, 6.44rem, 9.75rem, then 9rem and 10rem).
- `body:has(.home-band) #logo` is defined 10 times, `.site-bar` 6 times. `body:has(.home-band)` appears 56 times, but the band is now in the shell on every page, so the condition is always true.
- `@keyframes logo-arrive` is defined twice; `logo-handover`, `band-away` and `logo-travel` are overridden by later animations and do nothing.
- `.site-header { display: contents }` makes every later rule on `.site-header` (background, shadow, z-index, view transition name) apply to nothing.
- Specificity is won by doubling: `.home-band.home-band`, `.bg-primary.bg-primary`, and 17 `!important`, 11 of them in one block for phones.
- The comments argue with each other: "88 % Primär, 12 % Dunkel", later "reines #d65050, ohne die bisherige Abdunklung", later "10 %, das ist das Minimum".

Layout styles were meant to live with their layout (ADR 0013). 10 of the 22 `style.css` files of the layouts are empty and the largest is 1.8 KB; almost everything went into the shared file.

**The design brief became a log that contradicts the code.** `design/brief.md` grew from 1.2 KB to 8.1 KB in 48 commits; the colleague's chat edited it 67 times, writing pixel values into it. It now says the opposite of the CSS on at least seven points, and every chat starts from it:

| The brief says | The site does |
|---|---|
| square corners, no shadow on cards | `radius.card` is 0.75rem, and the components section of the same brief gives cards a soft shadow |
| the header is "pure CI red, no mixing" | the next paragraph mixes primary 12% with navy |
| the band's lockup is not the header's at double size | later: the band shows the same block at twice the size |
| band height 9.75rem wide, 6.44rem on a phone | the CSS that wins says 10rem and 9rem |
| the header is a red plate with white type | it starts white with red type and turns red when scrolled |
| the call to action is a yellow band | the template uses `bg-red` |
| the footer logo comes from a slot every layout declares | the shell uses the site asset |

`design/rules.md` has three lines, one of them stale (it says to use pink and red regularly; pink is used nowhere). The colleague added no rule in 109 turns; his preferences went into the brief.

**Copies instead of shared parts.** The same lightbox script is in 5 templates, `.prose-sm` is defined in 8 layout stylesheets, `.lightbox` in 5. 11 layouts serve exactly one page each, each from a request like "mach die X Seite schöner". That is allowed (the plan gives the agent layout freedom), but none of them reuses a part of another.

**Dead data.**
- A `footer_logo` slot is declared in all 17 authored layouts and set in all 82 pages; the shell no longer reads it.
- The home slogan is split out of the page title (`title.split(' – ')[1]`), and `labels.yml` holds a claim and lede that repeat the home page's slots.
- The shell has 6 menu icons matched by position to 5 menu entries, so reordering the menu gives entries the wrong icon.
- Unused: two starter layouts, the tokens pink and accent, the font Archivo (in the tokens, the font list and 3 files), 5 classes, and 40 media files (12.8 MB), among them comparison images made in the chat and 7 superseded logos.

**Back and forth.** Shadows were added, hardened, removed, replaced by a border, removed and added again nine times. The primary color went from green to teal to `#cf4545` to `#d65050`. The divider went vertical, horizontal, vertical. The wordmark went bigger, "eine spur zu groß", "eine spur zu klein". Commit messages are the raw requests ("ja", "4", "mach weiter", "funktionniert nicht"), so the history cannot be read without the chat.

Verdict: a clean skeleton with layers of patches on it. What code enforces (the guard, the tokens, the slot schema) held. What was left to the agent's judgement (one stylesheet, a prose brief, copying) drifted.

## 2. Where did getting things done get stuck?

### Counts

| | Setup chat | Colleague's chat |
|---|---|---|
| Person turns | 111 | 109 |
| New requests | 37 | 26 |
| Taste tweaks of a result | 35 | 38 |
| Corrections ("funktioniert nicht", "immer noch") | 28 | 23 |
| Repeats of an earlier request | 1 | 7 |
| Answers and meta (undo, continue) | 10 | 15 |
| Corrections and repeats | 26% | 28% |

The plan's target was one correction in ten turns; the earlier baseline was about one in five. About a quarter of new requests and tweaks were followed straight away by a correction. In about 22 replies the agent said a change was done and the next message said it was not.

### Where the turns went

| Theme | Turns lost | What happened |
|---|---|---|
| States the agent cannot see | about 15 | The scroll-driven hand-off of the logo from the band to the header took 12 turns, six corrections in a row ("still same behavour", "there is a scroll position without a logo at all"). The agent edited 6 to 17 times per turn and said it was fixed each time; at one point it asked the person to scroll. A card hover zoom took 6 turns. Submenu edges on hover took 3. `preview_page` was called 280 times, 178 of them on the home page, and only shows the top of a page at rest. `check_page` ran 62 times and found none of the reported defects. |
| No way to measure | about 15 | Vertical centring of the menu took 8 turns and ended in two rounds of "2px tiefer". The agent centred horizontally when "mittig" meant vertically, then wrote "Ich habe vorher genau gemessen" without a tool that measures. The language picker against the menu took 5 turns ("strenge dich hier viel mehr an!"). Sizes went "eine spur zu klein" after "eine spur zu groß". |
| A change in one place breaks another | about 6 | A view transition name hid the submenus. Scroll timelines without a fallback broke the header in Firefox and Android. A `pointer-events: none` from the logo work blocked the logo link later. The colleague's CSS mask made the setup person's logo fill the whole picture. The agent does not know what the other person changed. |
| A given value was replaced | about 4 | Asked for the red of the dates band, the agent used `#cf4545` and an 88% mix "for contrast"; the person had to type the hex value. |
| Script behaviour | 5, then thrown away | The easter-egg alert: the agent did not know that `/edit` is the editor and not the site, and could not run the script or see the dialog. |
| Import gaps | about 8 | See section 3. |
| Site-wide pictures | about 7 | The logo could not go into the header before site assets existed; for the required sponsor logo in the footer the agent added a slot to every layout and made 83 `set_slot` calls in one turn. |
| Invented facts | 4 | A diagram of the legal structure said "je 50 Prozent"; the real split is 51%. |

### The worst turns

The colleague's last three turns cost 21.5M input tokens, a fifth of his chat. He asked to apply the home page's components to all pages. The agent said "Logo-Blöcke verlinken überall zur Startseite"; they did not, because of the old `pointer-events: none`. The next turn was classed as content work, so thinking was off. It ran into the 40-step cap and ended with an empty reply. On the way it had overwritten `/crap-noise/` with invented values, emptied the English `/crap-ateliers`, created `/en/en/crap-ateliers`, and described pictures 14 times one after the other. The turn after that repaired the damage.

### Tools

| Tool | Calls | Failed |
|---|---|---|
| `edit_design` | 443 | 35 (8%) |
| `preview_page` | 280 | 0 |
| `edit_layout` | 164 | 11 (7%) |
| `set_slot` | 118 | 4 |
| `read_design` | 91 | 0 |
| `delete_page` | 86 | 1 |
| `edit_slot` | 81 | 7 (9%) |
| `check_page` | 62 | 0 |
| `write_page` | 51 | 12 (24%) |

Most failures were "that text is not there" (38): the agent edited from a copy of a file that had changed since. Seven were an unknown slot `body` right after writing a new layout. 23 design turns ended without a preview or a check.

### Routing and cost

- The setup chat was routed as setup work for 71 turns, long after the setup was accepted. Eight design turns of the colleague were routed as content work with thinking off, among them the one where he wrote "increase reasoning effort".
- Input: 150M tokens (setup chat) and 104M (colleague), 90% and 94% from the cache. 28 turns used more than 2M input tokens; the largest used 8M. The history budget limits earlier turns, but a long turn grows inside itself to about 300k tokens per step (a 42 KB stylesheet read, browser results).
- At the eval script's sample prices the two chats cost about $3 and $1.65. Cost was not the problem; wasted turns were.

### What worked the first time

Changing words, titles and labels; moving and adding menu entries; a sticky footer; a newsletter page; image weight; tracing and recoloring a logo as SVG; about twelve new page layouts in one turn each; single-property tweaks (2 to 3 steps, under 1k output tokens); and comparisons: the agent rendered four typefaces, the person answered "4", and it was applied.

## 3. Did the import work?

The import ran on 22 October in two turns: a proposal (15 steps, 5 minutes, 0.6M input tokens) and the import after "ja" (39 steps, 131 tool calls, 10 minutes, 3.4M input tokens). Some of what it hit was fixed in the editor the same night (exclude patterns, bulk delete, escaped gender stars, site assets, menu matching by title); the problems below marked *still open* are in the current code.

### What arrived well

The text of the main pages is faithful: the about page lost 0 of 12 sentences, the building phases 0 of 16, the workshop page 1 of 41. All 13 post dates checked are right. Umlauts are intact, and email addresses hidden by scripts were recovered. Posts went to the article layout. The menu has the source's groups (after the agent rewrote it by hand). The look took the ink, teal, yellow, square corners and Roboto.

### What did not

- **Half of the posts are missing (still open).** The source's post sitemap has 107 posts; 55 were imported. Missing are recent ones, such as `/hello-crap` and `/schlor-beisl`. The agent told the person only "ein paar sehr alte Beiträge" were left out. Causes: `summarizePaths` in `site-map.ts` cuts its list at 60 lines without saying how many more there are, and the posts sit at the root of the site, so they are not grouped. The agent wrote rules one post at a time. Then a catch-all run took 81 past events first, hit the cap of 200 pages, and the agent deleted them with 83 calls and never ran the import again.
- **No events.** The source's calendar had upcoming dates (a pub quiz, a film night, a winter market). The agent said the calendar was empty because there were no future dates. `packages/importer` can read iCal and group dates into events, but setup does not use it. One place was written by hand; the source has 13.
- **Pages built with Elementor lost sections (still open).** `/presse` lost 26 of 46 sentences and 42 of 43 photos; `/anfahrt` lost the bicycle directions, the map and the map link, and the person asked three times. `pick()` in `site-text.ts` takes the single block with the most paragraph text when a page has no `main` or `article`, and drops the blocks beside it. `walk()` drops text that sits next to a picture in the same block, so a post lost its closing paragraph and a link came out in four pieces. Iframes (a booking calendar, videos) are dropped without a note.
- **Pictures (still open).** 8 pictures are cut off at about 5,007,900 bytes and have no end marker: `safeFetch` stops at 5 MB and sets `x-truncated`, and `fetchPublicBytes` does not look at it. `originalPicture()` takes the uploaded original instead of the size the page showed, so 33 files over 1 MB make up 94 MB, and the home page loaded 10 MB of pictures. Duplicates are recognised only by their address (two pairs are identical). Pages deleted in bulk left 70 pictures behind. 139 of 182 pictures had no description, and later 78 had no alt text.
- **No redirects (still open).** `content/redirects.yml` is empty. Old addresses such as `/crap/ateliers`, `/ueber-uns/wer-wir-sind` and `/rappachgasse` lead nowhere, and 47 links in the content still point at the old site, 18 of them at full-size pictures in `wp-content` and some at PDFs that were never saved.
- **A missing translation blocks a page (still open).** All 13 pages of the first pass were refused because the site was set up German and English and the source has no English. The agent made English optional on its own. The person later asked to translate everything.
- **The look missed the brand colors.** Red `#d65050` and pink `#ff9191` are in Elementor's global color variables in the page's `:root`, which `inspect_website` does not read; the person had to give both.

Verdict: the text that arrived is good, and much of what failed has a plain cause in code. The agent's report about what was missing was wrong, because the tools gave it no counts to report.

## 4. What other tools do

Most of this comes from the vendors' own documentation, so the claims are theirs.

**Making the agent see the result.**
- Anthropic's harness research found that agents "confidently praise their own work", and that a separate, sceptical evaluator that drives a browser is easier to tune than a self-critical generator. Before a piece of work, generator and evaluator agree on criteria that can be tested.
- Replit runs its browser tests in a subagent, on a stripped DOM rather than screenshots, because the main context is already large. It reports autonomy going from 20 to over 200 minutes.
- Argos uses a pixel diff as proof that something changed at all, and lets the model judge only whether the change is the intended one.

**Keeping a design consistent.**
- Lovable keeps a design system as data and scans every generation for raw colors, one-off values, inline styles and local copies of shared components; a violation triggers a retry.
- Builder.io's guide enforces colors first and warns that enforcing spacing too early made agents invent token names; it prefers compilable examples over long rule files.
- Puck has an "assembly" mode that only fills typed fields of registered components and an opt-in "design" mode that creates components; scripts are off unless switched on.
- Framer's agent can audit a site for hard-coded colors that are not tokens.

**Saying exactly what you mean.**
- Lovable gives every element a stable id when it builds, so a click in the preview maps to the exact source, and a drawing on the preview goes to the agent with the screenshot. Simple edits are applied without a model call.
- Cursor and Onlook do the same in their design modes, with multi-select. Readdy queues direct edits and sends them as one batch.

**Imports.**
- Adobe's modernization agent first groups the pages of a site into templates, extracts tokens and global styles, rebuilds header and footer, then imports each template in bulk and compares every new page with the source in a "visual critique".

**Cost and context.**
- v0 keeps injected knowledge byte-stable so the prompt cache holds, fixes common mistakes deterministically in under 250 ms instead of asking the model again, and sends narrow edits to a fast model.
- Bolt's guidance is to start a new chat between tasks, because every message in a large project re-reads files.

**Learning from the agent.** Lovable gave its agent a tool to report its own frustrations; the team says it led to fewer futile retry loops and about ten fixes a day.

### Sources

- Anthropic, effective harnesses for long-running agents: https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- Anthropic, harness design for long-running apps: https://www.anthropic.com/engineering/harness-design-long-running-apps
- Anthropic, context engineering: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Replit, automated self-testing: https://frontier.replit.com/automated-self-testing/
- Argos, visual testing for AI coding agents: https://argos-ci.com/blog/visual-testing-ai-coding-agents
- Lovable, visual edits: https://lovable.dev/blog/visual-edits
- Lovable, preview toolbar: https://docs.lovable.dev/features/preview-toolbar
- Lovable, design systems: https://docs.lovable.dev/features/design-systems
- Lovable, the vent tool: https://lovable.dev/blog/we-gave-our-agent-a-vent-tool
- Builder.io, making agents follow a design system: https://www.builder.io/blog/how-to-make-ai-agents-follow-your-design-system
- Puck, design mode: https://puckeditor.com/docs/ai/design-mode
- Puck, AI slop vs constrained UI: https://puckeditor.com/blog/ai-slop-vs-constrained-ui
- Framer agent: https://framer.com/agent
- Cursor, design mode: https://cursor.com/changelog/design-mode-improvements
- Readdy, select to edit and quick edit: https://docs.readdy.ai/features/select-to-edit-and-quick-edit
- Adobe, Experience Modernization Agent: https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/ai-in-aem/agentic-capabilities/brand-experience/modernization/capabilities
- Vercel, how v0 became an effective coding agent: https://vercel.com/blog/how-we-made-v0-an-effective-coding-agent
- Bolt, token efficiency: https://support.bolt.new/best-practices/maximizing-token-efficiency
