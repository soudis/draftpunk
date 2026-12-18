# Agent harness plan

Goal: make the editor a reliable, cheap agent harness for building a housing project's website on the fly. Start from a minimal site, learn a design from reference sites, build a design system, then refine pages and content. The agent is free to give each page its own structure and layout. What stays fixed is that layouts and content are separate, and that everything the agent builds is stored in a catalog it can reuse.

This plan comes from reading the code and from a production chat database (`chat.sqlite`, three chats, 53 user turns) plus the live site at schlor.habidat.org. Token counts are estimates (3.5 characters per token). Prices are from the providers' public pages in October 2026.

## 0. Assumptions

- **No backwards compatibility.** The tool has only been tested, not used in production. Stored chats, existing site instances, the current layout files, the seed content and the current tool signatures can all be dropped. A fresh instance is made from setup. The production chats are kept only as prompts and expected outcomes for evals.
- **Layout freedom.** The agent may create a layout for one page. Nothing limits how many layouts a site has. The only hard rules protect the separation of content and design (section 3, Phase 2).
- **Revised decisions.** This replaces ADRs 0005, 0008, 0010 and 0011 in part (see section 5).

## 1. Baseline from production

| Measure | Value |
|---|---|
| Tool calls, three chats | 359 + 106 + 16 |
| `write_page` calls that failed validation | 49 of 194 (25%). 46 of those 49 omitted `lang`, 3 omitted `slug`. Most pages needed 2–4 attempts. |
| Other failures | `write_design` without `path`, `read_design` of a file that does not exist (`room.njk`, `kit.njk`), `read_website` of 404s and non-HTML |
| Prompt tokens re-sent, long import chat | about 88M over 359 tool steps. Final history about 535k tokens. Largest single turn about 12M. |
| Output tokens spent rewriting `styles.css` | 40 full rewrites, about 246k tokens. The stylesheet is about 30 KB and was also read in full several times (31 KB per read). |
| Output tokens, all `write_page` calls | about 64k |
| Website reads | 37 calls, 738 KB in one chat. Raw HTML stays in history for every later step. |
| Layouts created | 14 private layouts (`front`, `raum`, `eventroom`, `ws`, `ops`, `phases`, `structure`, `directions`, `access`, `funding`, `join`, `loans` and others) |
| User turns that were corrections | about 10 of 53: "layout barely changed", "page is blank", "footer broke", "chaotic", "can't publish" |
| Stored reasoning text | 850 KB across the three chats |

What the transcripts show:
- **The agent cannot see its result.** For the Veranstaltungsraum page it used the `room` kit layout with guessed field names. Nothing new rendered, and the agent reported success. A later fade-in script left the whole site at `opacity: 0` (a white page).
- **Many layouts are not the problem, but there is no way to find or reuse them.** The agent created 14 layouts and reused none by choice. It re-read `styles.css` (31 KB) and other layouts each time to remember what existed. Class names collided in the shared stylesheet (`band`).
- **Layout fields are guessed.** Nothing tells the agent which fields a layout reads, so it passes names the layout ignores.
- **Slot-only pages hit a publish check.** Pages whose layout reads slots had an empty body. Publish blocked on a missing German body twice, and the agent invented body text that the layout never shows.
- **Exploration is expensive.** The first turn on a redesign request made 38 tool calls, about 25 of them reads and searches, before writing anything.
- **Bulk imports hit limits.** After the first import turn the agent said it would "write the pages again in smaller packages". `chatErrorText` truncates validation errors, so the real cause is not logged.

## 2. Targets

| Metric | Baseline | Target |
|---|---|---|
| Tool-validation failure rate | 25% of `write_page` | under 3% for every tool |
| Prompt tokens per turn (before caching) | up to 12M, long chats | under 2M. Cache hit rate over 80%. |
| Output tokens for a one-line style tweak | whole 30 KB file | under 1k |
| Corrections needed after a design request | about 1 in 5 turns | 1 in 10 or fewer |
| Words lost or added by a design change | not measured | 0, enforced in code |
| Layouts and sections listed in the catalog with purpose and slots | not tracked | 100% |
| Slots a page sets that its layout does not render | not detected | 0, reported before the reply ends |

There is no target on the number of layouts.

## Status

Phase 0 and Phase 1 are built, with these differences from the plan:
- `write_page` already takes every language at once (`languages`), as a Phase 1 change, because it was the most frequent failure. Phase 2 replaces it with slots.
- The publish check already treats a page as complete when its layout reads slots and they are filled, so a slot-only page needs no invented body text. Phase 2 replaces it with the schema check.
- Tool inputs are checked inside the tool (`lib/tool-kit.ts`) instead of by the SDK. The SDK's own message repeats the whole input, which doubled the cost of every failed page write.
- Pruning (`lib/history.ts`) also drops stored reasoning and stubs the large input of old `write_design` and `write_page` calls, not only old results.
- Eval scenarios run offline except `setup-from-url`. Run them with `pnpm --filter @schlor/editor eval -- --scenario all --base-url … --model …` (key in `LLM_API_KEY`), and print usage from a chat database with `pnpm --filter @schlor/editor report -- --db path/to/chat.sqlite`.
- Not yet measured against a real model; the baseline in section 1 is the comparison to beat.

Phase 2 is built in its first step (see [ADR 0013](adr/0013-site-owned-layouts-with-typed-slots.md)):
- Layouts are folders (`layout.yml`, `template.njk`, `style.css`) with typed slots, and a page is one YAML file with a title per language and slot values.
- Styles of a layout are nested under `body[data-layout="name"]` by the generator, with keyframes and font-face kept outside.
- `design/labels.yml` holds interface words per language. The layout guard refuses visible words in any template and shell, page names in any language, picture addresses and `content:` words in any design file.
- The agent sees a catalog of layouts (purpose, slot signature, pages using it) in the system prompt, and has `list_layouts`, `read_layout`, `write_layout`, `fork_layout`, `delete_layout`, `replace_layout`.
- After a design change the tool lists words a page no longer shows (`lostContent`, from the generated pages).
Phase 3 is built:
- `edit_design`, `edit_layout` (template, style, or layout.yml), `set_slot` and `edit_slot` replace text that appears once, or set one slot or one place in a list or group, with the same checks as the full writes. A change that cannot be placed says why (not there, different spacing, or several matches).
- Dropped from the plan: running the full build only once at the end of a reply. A full generate takes about 0.4 s for 130 pages, and the per-write build is what returns template errors and the "words no longer shown" report to the agent.
- Tool definitions are now about 5.7k tokens and the system prompt about 2.1k, both stable between requests so they are cached.
- `read_layout` already takes a part. `read_design` takes an offset.

Phase 4 is built (looking at the result):
- A browser is optional. `BROWSER_URL` points at a Chromium that speaks the DevTools protocol (tested over a local debugging port), or `BROWSER_PATH` runs a local Chrome. Without either, the tools below do not exist and nothing changes. A Chromium container as a sidecar is the intended setup; Chrome only accepts DevTools connections for `localhost` or an IP address as the host name, so use the container's address (not tested against a real container).
- Pages are served to the browser from the generated draft, and nothing else leaves the machine.
- `check_page` lists what is wrong at phone width (375px) and desktop width (1280px): text with too little contrast (computed from the real colours behind it), a page that scrolls sideways and what reaches out, pictures that did not load, slot words that are in the page but not visible (hidden by CSS), an invisible page, a missing h1, script errors.
- After every design write (`write_layout`, `write_design`, `edit_layout`, `edit_design`, `replace_layout`) the tool result also carries what the browser found on the pages that show the change (the pages of that layout, or the home page and one page per layout for a shared change). A problem is reported once per request. A browser that fails never fails the change.
- `preview_page` gives a vision model a screenshot (JPEG, whole page to 2400px). It reaches the model as a user message for the next step only, then is gone, so it never stays in the history or the stored chat. Whether a model reads pictures comes from a list of documented models, or `LLM_VISION=1` or `0`.

Phase 5 is built (reading other websites):
- With a browser: `inspect_website` describes how a public page looks in about 300–600 tokens (colors by role, fonts and sizes, corners and shadows, content width, the menu, and the sections from top to bottom with their colors and sizes). A vision model also gets a picture of the whole page for the next step. `read_page_text` gives the page's words as markdown with link and picture addresses, after scripts have run, so hidden email addresses and lazy pictures are in it, and menus, footers and cookie banners are left out. `save_reference` and `read_reference` keep a site the person likes in `design/references/<site>.md`, and the system prompt lists them.
- Without a browser: `read_website` as before. `site_map` (links to the same site and the sitemap, grouped when long) works either way.
- A page is cached for six hours beside the chat database, so asking again does not render it again.
- The reader cannot reach a private address. `safeFetch` checks the address at the moment the socket connects, which closes the gap where a name answers with a public address first and a private one later. The browser never touches the network itself: every request it makes goes through that fetch, with limits on the number and size of requests, no POST, no WebSocket, and no service workers. It sends a normal browser user agent.
- `save_picture` now says to save only a picture the person owns or may use, and the prompt says to copy a look, not a site's words or pictures.
- Tried on schlor.org and two other public sites (5–10 seconds a page).
- Not built: the `import_pages` tool of the plan. The importer package knows one WordPress site; a general bulk import is better built from `site_map` and `read_page_text` once the agent has been seen to use them.

Phase 6 is built (design system and durable rules):
- `design/tokens.yml` has colors (with an on- color for each fill), fonts, corner radii and content widths. The generator turns it into the Tailwind theme (`bg-primary`, `text-on-primary`, `font-serif`, `rounded-card`, `max-w-content`). Spacing tokens were left out: Tailwind 4 has no named spacing keys that generate classes. The starter layouts use the tokens, and the prompt lists them.
- The token lint is advice, as decided: a write is done, and the tool lists what is new in it: a raw color (named as a token when it is one, or the nearest token), a font that is not a token, a default palette color, an arbitrary color value, an inline style. The same finding is not told again. `check_design` reviews every file, token pairs that read badly together (a text color on its fill under 4.5:1), layouts nobody uses, and layouts that take exactly the same slots. The catalog also shows "same slots as".
- `add_rule` keeps a lasting preference in `design/rules.md` (one line, at most 30, no duplicates), and the prompt lists the rules. Setup proposals may carry `tokens`.
- ADR 0014 records that tokens advise and do not refuse.

Phase 7 is built (model routing and provider checks):
- A request is classified as setup, design or content work (`lib/routing.ts`). It is content work only when it clearly asks to change words, facts, dates or pages and says nothing about the look, or contains a web address; anything unclear counts as design and gets the main model. A cheaper model for content work is optional: a second model name in the settings dialog (same address and token), or `LLM_CONTENT_MODEL`. The step log records the task and the model of every step, and the usage report shows tokens per task.
- Thinking is off for content work and for naming a chat or describing a picture, and the provider's own default for design and setup. `LLM_THINKING=off|default` overrides it for every request. It is switched off the way the provider documents it: `thinking: {type: disabled}` for DeepSeek and Z.ai, `reasoning_effort: minimal` for OpenAI gpt-5 and later; other providers are left alone.
- DeepSeek in thinking mode returns 400 if the chain of thought of any earlier assistant message is missing from a request that carries tools (from its documentation, not from a call). The history keeps the chain of thought for DeepSeek while thinking is on, instead of dropping it from older turns, and an assistant message without one gets an empty one. Tested through the real tool loop against a fake server; not against DeepSeek's API.
- Reading several files in one step is in the prompt, and `read_page` reads every language at once, from earlier phases.

First real runs on deepseek-flash (four editing scenarios and a setup from schlor.org): every check passes, 0 of 33 tool calls failed in the editing scenarios against 25% of `write_page` calls in production, 85–91% of input cached, and the four editing scenarios cost about $0.013 together at off-peak prices. DeepSeek's thinking mode ran through 8–12 tool steps and two turns without a 400. The setup run cost about $0.02 and was mostly the proposal itself in output tokens. What the runs found, and what was done:
- A model sent `labels` as the text of a file, and accepting spread it into 100 one-letter keys. A proposal part sent as text is now read as data, and text that is not data is refused. The setup scenario now accepts the recorded proposal on a copy and checks the result, because a proposal that is only recorded changes nothing on the site.
- One `propose_setup` call failed with "JSON parsing failed", and the SDK's own message repeats the whole input. Arguments with a raw new line in a text or a trailing comma are now repaired without changing a word. Arguments that are cut off or broken in another way are not guessed at: the tool answers with a short instruction instead. DeepSeek and Z.ai get a 32k output limit so a long answer is not cut off in the middle of its arguments, and a long proposal goes in several `propose_setup` calls, each adding its parts.

Not built yet: reusable sections shared by several layouts (the starter layouts repeat their markup). The importer package writes the new page format but only knows the old fixed layouts.

## 3. Phases

Each phase can ship alone. The order is by value over effort, except that Phase 2 is the foundation for most of what follows.

### Phase 0: measure first (S)

Without this the targets cannot be checked, and model swaps (GLM, DeepSeek, Kimi) cannot be compared.

- Log per step in `app/api/chat/route.ts`: input, cached and output tokens from the AI SDK `usage`, tool name, validation error, step count. Store beside the chat database.
- Stop truncating validation errors in `lib/api-error.ts` for the log (keep the short text for the UI).
- Turn the production chats into eval scenarios: first user message plus the expected end state for setup from a URL, a layout-only request, a content-only request, and a refine request.
- Add an eval runner that replays a scenario against a model and reports retries, steps, tokens and cost.

Done when: one command prints the table in section 2 for any model.

### Phase 1: cheap fixes to the current tools (S–M)

These do not depend on the new content model. Since nothing needs to stay compatible, replace rather than extend.

1. **Honest schemas.** Anything the description calls "Required" is required in the Zod schema (`path`, and in the interim `lang`). Remove duplicate inputs from `write_event` and `write_place` (`titleDe`, `titleEn`, `nameDe`, `nameEn`). Use `z.preprocess` to accept a string where a language map is expected (assign it to the default language) and a JSON string for `dates`.
2. **One error contract.** Tool failures return `{ ok: false, error, hint }` or throw. No more plain strings that look like success (`Nothing was written`, `Missing page`, `Unknown place`).
3. **Repair invalid input.** Extend `repairUnavailableTool` in `lib/tools.ts` to handle invalid input as well as unknown tools: coerce, or re-ask the model once with the schema error.
4. **Prompt order for caching.** In `systemPrompt`, put the static rules first and the dynamic parts last. Today the brief comes first, so a brief rewrite invalidates the cache for the whole static prompt. DeepSeek cached input is about 50 times cheaper than uncached input.
5. **Dedupe the prompt.** One rule, one place. Use headings instead of one 7k-character paragraph. Remove text that the tool descriptions already carry.
6. **Delete leftover mode code.** Remove `lib/mode.ts`, `reject_tool`, `read_site` (same as `read_website`), the `mode` field in stored chats and the content/design split in `toolsFor`. Setup stays as its own tool set.
7. **Prune old tool output and images.** In `prepareStep`, replace `read_*`, `list_*` and `read_website` results older than the current turn with a one-line stub. Do the same for any image parts, as soon as the step that used them is over (images arrive in Phase 4 and 5; build the pruning here so it is ready). Add a compaction step when history passes a token budget (for example 150k): keep user messages, assistant summaries and commit ids.
8. **Say when output is cut.** `read_website` and `read_design` state when they truncated and how to get the rest.

Done when: the Phase 0 report shows tool-validation failures under 3% and prompt tokens per turn at least halved on the replayed scenarios.

### Phase 2: site-owned layouts, sections, slots and a catalog (L)

This replaces the kit's closed set of section shapes and the split between section-list layouts and private templates.

**Layouts are units the site owns.** Each layout is a folder:

```
design/layouts/<name>/
  layout.yml     purpose (one line), slot schema, tags
  template.njk   markup. Text comes only from slots and labels.
  style.css      styles for this layout only
```

- **Typed slots.** A slot has a type: `text`, `markdown`, `image`, `link`, `date`, `list<T>`, or a group of slots. It says whether it is required and whether it is translated. Images and links are stored once; text is stored per language. The schema is where "every page gets a different content system" lives: the page's content shape is the layout's slot schema.
- **Sections are reusable parts.** A section is a partial template with its own slot schema (hero, cards, band and so on). A layout composes sections and declares them as slot types, for example `cards: list<card>`. The starter set in the seed is the current 11 shapes, copied into the site so the agent can edit or fork them. Adding a shape no longer needs a software change.
- **Scoped styles.** The generator wraps each page in `layout-<name>` and nests the layout's `style.css` under it, so one layout cannot restyle another and class names cannot collide. Shared look stays in `tokens.css` and `base.css`. The shell has its own file. There is no 30 KB stylesheet to rewrite.
- **UI labels.** Short interface strings such as "When?", "Where?" or "Read more" live in `design/labels.yml` with a value per language and are used in templates as `{{ t('when') }}`. They belong to the design, not to a page, and need translating once.
- **Pages.** One file per page, `content/pages/<slug>.yml`: `layout`, `date`, and `slots` with values. Translated values hold one entry per language; images and links are stored once. This removes the one-file-per-language drift behind the missing German page and the half-saved pages. Markdown stays markdown inside the slot.
- **Catalog.** The generator builds `design/catalog.yml` from the layout and section folders: name, purpose, slot signature (for example `title:text*, lede:text, hero:image, items:list<card>`), and which pages use it. A compact version goes into the system prompt (about 40 tokens per layout). The agent reuses a layout when its slots fit, forks one when close (`fork_layout`), or writes a new one. It may do any of these for a single page.
- **Brief.** `design/brief.md` shrinks to the shared look. Each layout's purpose lives in its own `layout.yml`, so there is no per-layout line to rewrite.

**Tools.**
- `list_layouts`, `read_layout(name)` (template, schema, style and one example of slot values from a page using it), `write_layout({name, purpose, slots, template, style})` as one atomic write, `fork_layout(from, to)`, `delete_layout(name)` (moves pages or refuses while pages use it), plus the same trio for sections.
- `write_page({slug, layout, date?, slots})` writes every language at once and validates `slots` against the layout schema. A missing required slot, an unknown slot, or a wrong type is reported with the schema.
- `write_layout` checks that the template only references declared slots, that every declared slot is rendered somewhere, and that sections referenced exist.

**What the guard enforces (and nothing more).**
1. **No literal text in a design file.** After removing tags and Nunjucks tags, a layout, section or shell template may hold no visible words. Text comes from slots or labels. This replaces the 8-word prose heuristic, and it also closes the gaps for short taglines and for the shell.
2. **No page names and no picture addresses in design files.** Keep the current page-name check, but compare against titles in every language. No `/media/` in templates or CSS.
3. **Page content cannot hold design.** The sanitizer already strips class, style and script from content.
4. **Content-preservation check.** After a design write, render every page and confirm each slot value still appears in the output. Flag output text that came from neither a slot nor a label. Use the markers `markContent` already produces. The reply reports "0 words changed" or lists what changed.
5. **Publish check** follows the schema: required slots must be filled in every non-optional language. A page whose layout has no body slot needs no body.

Everything about structure (how many layouts, what they look like, whether a layout serves one page) is the agent's decision.

Done when: setup from a URL creates layouts with slot schemas and pages that fill them with no guessed field names, and a layout-only request can neither add nor drop a sentence.

### Phase 3: patch tools (M)

- `edit_layout({ name, part: 'template'|'style'|'layout', find, replace })` and `edit_shell` / `edit_tokens` likewise. The find string must match once; otherwise return the number of matches. Rebuild only the touched layout while the agent works, and run the full `generate` once at the end of the reply.
- `set_slot({ slug, slot, lang?, value })` and `edit_slot({ slug, slot, lang, find, replace })` for small content edits. Reuse `applyContentCorrection` in `packages/generator/src/hints.ts`. This ends the full-body rewrite for a one-word change and the read-before-write rule.
- `read_layout` accepts a part, so the agent can read the template without the style.

Done when: a "change the accent colour" request costs under 1k output tokens and one full build.

### Phase 4: verify before claiming (L)

- `check_page({ slug, viewport })` renders the generated page in headless Chromium (Playwright, added to the Dockerfile) and returns text findings: slots not rendered, empty sections, text contrast under 4.5:1, horizontal overflow at 375 px, the whole page at opacity 0, missing images, console errors.
- `preview_page` returns a screenshot to the main model. There is no separate vision model. Once the agent has used a screenshot (the end of the step that received it), the image is replaced in the history by a one-line stub such as "screenshot of /werkstatt at 375 px, dropped", so it is not re-sent on later steps or turns. The stored chat keeps the stub, not the image. A text-only model gets the `check_page` text findings and no image.
- Verification gate: after a reply that wrote design files, the harness runs `check_page` on the affected pages and gives the agent one repair step with the findings. The reply may not claim a change until its check passes.
- Fold the existing `unusedFieldNote` and `documentOpacityRefusal` checks into this.

Done when: the Veranstaltungsraum and fade-in failures from the production chat are caught inside the same reply.

### Phase 5: read websites for design (L)

- `inspect_website(url)`: render with headless Chromium, return a design profile of about 600 tokens: palette with roles (page background, text, heading, link, button, header, footer), fonts and sizes of body and headings, radius and spacing, the section sequence of the page, and stored desktop and mobile screenshots.
- `read_page_text(url)`: readable text as markdown, with image addresses, instead of raw HTML. Replaces `read_website`.
- `site_map(url)`: internal links and `sitemap.xml` entries so the agent chooses pages.
- Cache fetched pages and profiles on disk by URL.
- Store each profile as `design/references/<host>.md` with the person's remark (for example "liked the hero, not the menu"). The brief links to them, and `read_reference` recalls them.
- Read reference sites in a sub-call that returns only the profile, so raw HTML never enters the main history.
- Fix `assertPublicUrl` so the address that was checked is the one that is fetched (DNS rebinding). Send a normal browser user agent. Note image licences in `save_picture`.
- For imports of many pages, reuse `packages/importer` (see `structure.ts`) behind an `import_pages` tool with progress, instead of 15+ separate reads and one huge write turn.

Done when: setup from a WordPress site produces a profile with correct palette roles and fonts without the agent reading any HTML.

### Phase 6: design system and durable rules (M)

- `design/tokens.yml`: palette roles (including an on-colour for text over fills), type scale, spacing, radius, widths. The generator builds `tokens.css` and the Tailwind theme from it. A compact summary goes in the prompt.
- Token lint is a warning, not a refusal. `write_layout` and `check_page` report raw hex colours, Tailwind arbitrary values, fonts that are not tokens, and inline styles, and name the token to use. A site may turn it into a refusal. The agent stays free to design; the lint keeps the look consistent.
- `design/rules.md`: short durable preferences ("no full-bleed photos"). The agent appends when the person states one. Included in the prompt.
- Catalog hygiene: the catalog flags near-duplicate layouts (same slot signature) and layouts no page uses, as suggestions, never as blocks.

Done when: a second chat on the same site stays inside the palette and fonts the first chat set up, and states which rule or reference it followed.

### Phase 7: model routing and provider checks (S)

- A setting per task type: cheap model for content edits, stronger model for setup and design.
- Thinking on or off per request type.
- Test DeepSeek thinking mode with tool calls. `lib/gemini.ts` already carries Gemini thought signatures between steps; DeepSeek may need its reasoning text sent back during a tool loop, or thinking turned off. Not verified.
- Tell the agent to read several files in one step. `read_page` returns all languages.

## 4. What this lets us delete

- Section-list layouts (`.yml`) and the `.njk`/`.yml` split in `readDesignFile`, `layoutShapes`, `layoutLabel` and `missingDesign` in `lib/tools.ts`.
- `lib/section-fields.ts` (`sectionListNote`, `unusedFieldNote`) and the shapes in `packages/generator/shapes`, which move into the seed as site-owned sections.
- The per-language page files, the `fields` merge in `write_page`, and the sibling-language check.
- `lib/mode.ts`, `reject_tool`, `read_site`, stored chat `mode`.
- The 8-word prose heuristic in `lib/layout-guard.ts`.
- The seed brief's per-layout lines, and the existing instances and chats.

## 5. Decisions needed and ADRs

Decisions:
1. **Page storage:** one YAML file per page with slots. Decided.
2. **Section name:** keep "Section". It is already in the glossary and the prompts, and the person says "Sektion" in the production chats.
3. **Events and places:** their data stays as typed records (`fields.yml`, `content/events`, `content/places`), because the calendar, iCal export and filters depend on a fixed shape. Their templates (event page, calendar, archive, and any list page) move into the same layout-folder format, so the agent edits them with the same tools and the catalog lists them.
4. **Chromium: added.** Default is a sidecar container with headless Chromium, which the editor reaches over the DevTools protocol (Playwright `connect`), so the editor image stays as it is. Installing it into the editor image instead adds roughly 300–500 MB to the current `node:22-bookworm-slim` base (not measured; build both and compare with `docker images`) and is the fallback if a sidecar is awkward in the habidat-setup deployment. Use one shared browser, a larger `/dev/shm`, and a render timeout. Renders of the draft are private and local; only public pages that the person names are fetched from outside, and they go through the existing address checks.
5. **Screenshots: main model only, dropped from history.** No separate vision model. A screenshot is sent to the main model for the step that needs it, then replaced by a one-line stub in the history. Check once that the chosen provider accepts images in the chat format (DeepSeek's `deepseek-flash` lists vision support; not verified). A text-only model works from the `check_page` findings.

ADRs to write:
- **Site-owned layouts with typed slots and a catalog.** Supersedes 0005 (structured fields), 0008 (section shapes), 0010 (private layout reads slots) and the page-file part of 0001. Records why the closed shape set and the per-language page files were dropped.
- **No literal text in design files; labels for UI strings.** Replaces the prose heuristic.
- **Verification gate before a reply may claim a change** (Phase 4).
- **Content-preservation check on every design write** (Phase 2).
- 0011 (one editor mode) stays and is finished by Phase 1.

Glossary terms to add or change when built: **Layout** (now a folder with a slot schema), **Slot** (typed, per layout), **Section**, **Catalog**, **Label**, **Design token**, **Reference**, **Rule**.

## 6. Suggested order

1. Phase 0, then Phase 1. These are small and cut cost and failures immediately.
2. Phase 2, the foundation. Write its ADR first. It can be built in two steps: slots and `write_page` first, then layouts as folders with the catalog and scoped styles.
3. Phase 3, then Phase 4.
4. Phase 5, then Phase 6 and Phase 7.

## 7. Next: the editor, setup, and the baseline

Decided in a grilling session; ADRs 0015 and 0016 and the glossary terms Tips and Baseline record the reasons.

**Stage A: the baseline** (built; see the end of this section)
- The generator adds picture attributes, `sitemap.xml`, `robots.txt`, `404.html`, font preload, canonical, descriptions and Open Graph tags.
- The starter shell and styles self-host Source Sans 3 and Source Serif 4, add `@view-transition`, a picture fade-in, a skip link, visible focus, reduced-motion handling, and a phone menu. No external host anywhere.
- The layout guard refuses external resources in templates, shell and stylesheets. Outbound links stay allowed.
- `add_font` downloads an open-licence family on the server and registers it as a token.

**Stage B: setup that starts by itself** (built; see the end of this section)
- A fresh instance opens in Setup with a scripted first message and quick replies, no model call: project name, what it is, languages, a site whose look is liked or a mood, expected sections, calendar yes or no, email and imprint details. Only the first two are required, and "skip" keeps the plain starter. The answers go to the agent as the first message.

**Stage C: Tips**
- An empty chat shows a short card with example requests, brought back by a "?" in the top bar. The editor's texts, Tips and the scripted questions are German and English, German first, switched in Settings.

**Stage D: the editor UI**
- In order: the top bar (site name, page switcher, desktop and phone preview, Edit Mode in a preview toolbar, one strong Publish with a change count, Revert in a menu) and the composer; then the chat (clearer messages, tool steps folded into one line, an Undo on each change); then the Settings drawer and a two-tab phone layout. Hand-written CSS with variables, light and dark.

**Stage E: a source site in setup** (built; ADR 0017; see the end of this section)
- Three scripted steps after the project name: "Is there already a website of yours?" (a link, optional); "What should I take from it?" (look, texts, pictures; shown only with a link); "The main pages or every page and post?" (shown only when texts or pictures were chosen). Choosing "look" skips the "model site or mood" question. "What is it?" stays required. The review and the first message name the source site and what to take.
- The setup prompt: take words and pictures only from a source site named for that purpose; read the pages that match the chosen sections, plus contact and imprint, and put them in the first pass (up to about 10 pages); say plainly when the site could not be read.
- `import_pages`: the agent sets a mapping from a few pages; the tool reads each page (`read_page_text`), writes it with `write_page`-level checks, saves its pictures through the picture pipeline, and reports progress and what did not fit. Limits: 200 pages and 300 pictures per run, a list of what was skipped, `content/sources.yml` for continuing. It runs after the proposal is accepted, as one reply (one Undo). Languages: only those both sides have, nothing translated. The imprint is taken, the privacy page is not, and the menu follows the chosen sections.
- Tips: the card now says a link gives the look, and the person can say to take its texts and pictures too.
- Evals: a setup with a source site (schlor.org), the first pass and a full import.

**Stage F: robustness after the first real setup** (decided, not built; ADR 0017 amended, ADR 0018)

The first real setup (22 Oct, before Stage E; one chat, 6 turns, 66 steps, 6.1M input tokens of which 89% cached, 116k output) ended in a chat that failed on every message. What the chat database showed, and what is done about each:
1. A chat locked on "Messages with role 'tool' must be a response to a preceding message with 'tool_calls'". `fitBudget` in `lib/history.ts` drops an assistant message and stops before its tool results when the budget is reached, so orphan tool results lead the history; reproduced from the stored chat with reasoning pass-back on. Fix: drop assistant and tool messages as one group, and finish with a repair that removes any tool result without its call and any call without its result; a failed turn leaves no empty assistant message in the history; one unit test per case, and a test that replays the stored chat.
2. The model wrote a tool call as text (`<｜｜DSML｜｜ calls>`); the step ended with "stop", the call never ran, and the person saw the markup. Fix: the markup is hidden in the chat, and the step is retried once with a short nudge saying the last call was not run.
3. Pages proposed with the generated layouts `calendar` and `archive` were only refused at `accept_setup`, 14 steps later, and the setup was never accepted. Fix: `propose_setup` checks page layouts (and the other fixed rules) when it records, and says what to change; `accept_setup` stays all-or-nothing but lists everything to fix. A "Finish setup" button next to the Setup toggle ends a setup that was built by hand. The prompt says the calendar and the news list are generated: the menu links to them, no page uses their layouts.
4. `read_page_text` on `schlor.org/newsletter` failed with "it could not be reached". Not the redirect to `/newsletter/` (that works), but the redirect after it, to a newsletter service on another host whose certificate had expired; the message hid this, so the agent took the page for missing. Looking into it showed a worse thing: the browser follows a redirect itself and does not ask the route again, so a public page could send it to a private address and the browser fetched it directly (tried: it read a page from a server on 127.0.0.1). Fix: no redirect reaches the browser; the reader follows each hop through the checked fetch, and a failing hop is named ("it redirects to X, which could not be read: Y. That is another site; this page itself is there."). A browser launched here also gets a dead proxy and no name resolution, so a request that is not answered by the editor reaches nothing. A Chromium sidecar (`BROWSER_URL`) cannot be given those flags: it must run without a route to private networks.
5. Three parallel `write_page` calls had arguments that could not be read, and the broken text is replaced by a marker, so the cause is unknown. Fix: keep the first 4,000 characters of the raw arguments of a broken call in a log table, with the finish reason and token counts.
6. The person had to ask for a menu with groups and for it to match the original, and the dropdown did nothing on hover. Fix: groups in `nav.yml` are rendered by the starter shell and generator (hover and focus on a wide screen, tap on a phone), and `check_page` hovers every menu entry and reports sub-links that stay hidden. When a source site is used, its menu structure is copied and pointed at the imported pages; entries without a page are listed (ADR 0017 amended).
7. History size (ADR 0018): thinking off for mechanical work, older turns replaced by what the site shows past about 100k tokens.

Order: the quick fixes first (1, 2, 3, 4, 5) in one release, pushed together with Stage E after one real run of the `setup-with-source-site` eval against the model; then the menu (6); then the history size (7).

### Stage A is built

- The generator adds `loading`, `decoding`, `width` and `height` to every picture (the picture in the header and the first one after it stay eager; an attribute the design wrote is kept), a description, Open Graph, canonical and theme-color tags (a tag the design wrote is kept), font preload links, `robots.txt`, `404.html`, and `sitemap.xml` and canonical addresses when `site.yml` has a `url`.
- Fonts are `design/fonts.yml` plus woff2 files in `media/fonts`; the generator makes the `@font-face` rules. The starter has Source Sans 3 (400, 700) and Source Serif 4 (400, 600), about 73 KB, and its shell loads nothing from another host. A skip link, a phone menu (a checkbox, no script), visible focus, reduced-motion handling, a color behind loading pictures, and `@view-transition` are in the starter.
- The guard refuses a template, the shell or a stylesheet that loads from another host (outbound links, data addresses and canonical or alternate links are fine). The preview browser reaches no other host either.
- `add_font` downloads an open-licence family (OFL, Apache, MIT, Ubuntu) from the Fontsource catalog on the server, once, into the site, registers it, and can set the font token. Tried against the live catalog with Lora: two files of 21 KB, loaded from the site, with no outside request. A font token whose family has no file is reported.
- Setup proposals may carry `site.url`. The prompt tells the agent what every site has.
- Not done in this stage: asking for the published address during setup (it belongs to the scripted questions in stage B).

### Stage B is built

- A fresh instance (setup not accepted, empty chat) opens in Setup and shows seven scripted questions, one at a time, in the editor's language: project name and what it is (required), languages, a site or a mood, sections, calendar, contact and imprint. Quick replies are buttons; the person may write their own words. A review step lists the answers, each of which can be reopened, and "Start the setup" sends them as one message. Asking costs no model call. "Skip and start from the plain starter" is on every step and writes `setup.yml` without a proposal (`POST /api/setup`).
- The published address is not asked: the deployment supplies it as `SITE_URL`, and `url` in `site.yml` overrides it.
- The editor has a language (German by default, English in Settings) kept per browser; only the setup texts use it so far (`lib/ui-text.ts`).
- The setup prompt knows the format of that first message and says to use the answers, ask nothing already answered, and leave missing details as short placeholders.
- Tried in the browser against a mock model: the questions, chips, review, send, skip, and a second new chat. Not yet tried with a real model.

### Stage C is built

- An empty chat shows a short Tips card: four points (say what should change, Edit Mode for text on the page, Undo, Publish when happy) and three example sentences. An example fills the composer and focuses it; it does not send.
- A "?" button in the top bar opens the same tips in a window at any time. The card goes away once the chat has a message.
- The texts are in `lib/ui-text.ts` in German and English; a test checks that both languages have every key and that each tip stays short.
- Tried in the browser: the card, the example chips, the "?" window, the language switch to English.

### Stage D, step 1 is built (top bar and composer)

- One bar across the whole window: site name, a page switcher (it follows the preview when a link is clicked, and keeps the language shown), a Computer / Phone toggle for the preview, then the number of unpublished changes, one strong Publish button with that number, a "⋯" menu (Tips, Settings, Revert draft) and the account menu. `GET /api/pages` lists the pages with their address in each language; the change count comes from `GET /api/publish`.
- Edit Mode moved out of the site into a toolbar above the preview, with a hint line while it is on and a Reload button. The phone preview is a 390 px frame.
- The composer is one card: the field grows with the text, Enter sends and Shift+Enter starts a new line (on a device with a mouse; a touch keyboard keeps Enter as a new line), the picture buttons and a Send button sit inside it.
- The bar, the composer, the publish and revert windows and their notices use `lib/ui-text.ts` (German and English).
- Colors are variables with an accent, and a dark set follows the system. Tried in the browser in light and dark, on a desktop and a phone-sized window.
- Still to do in stage D: the chat (messages, folded steps, Undo on each change, chat picker in a chat header) and the Settings drawer with the two-tab phone layout. The Setup pill and chat picker still sit in the composer until then.

### Stage D, step 2 is built (the chat)

- The Computer / Phone toggle moved from the top bar to the preview toolbar, next to Reload, because it only changes the preview.
- A chat header holds the chat picker, a Setup toggle (only while setup is open), "+ New", and delete with an inline "Delete this chat?" question. The composer now holds only the message field.
- Your messages are bubbles on the right; the editor's replies have no box. Everything a reply did is folded into one line, for example "2 steps · 1 change saved"; opening it lists the saved changes and the tool steps. While a step runs, the line shows it with a pulsing dot.
- The "working" line is in the editor's language and says what kind of thing is going on: looking things up, changing the website, checking the result. `toolKind` in `lib/activity.ts` sorts the tools into those groups.
- Every reply that changed the site has its own Undo, not only the newest. The draft stores one commit per reply (`reply_commits`); `undoReply` takes any earlier reply back, as long as no later change edited the same files, and says so when one did. Revert draft clears them all.
- The tips and the bar both say "Publish" and "Undo", so the words match the buttons.

### Stage D, step 3 is built (Settings and the phone layout)

- Settings is a drawer from the right with three sections: Website (name), Editor (language) and AI model (address, model, the cheaper model for plain text edits, token). Escape and a click outside close it. A site without a token opens it with a short note saying why. All its texts are in German and English; the code lives in `app/edit/settings.tsx`.
- Below 800 px the window has two tabs, Chat and Preview, at the bottom. The top bar shrinks to the page switcher, Publish with its count, the menu and the account. Picking a page opens the Preview tab; a change that a reply saves puts a dot on the Preview tab until it is opened. The preview toolbar keeps Edit Mode and Reload and drops the Computer / Phone toggle, since the window already is a phone.
- Tried in the browser at desktop width (light and dark) and at 375 px.
- Stage D is now complete. Not done: trying the whole editor with a real model, and the two-column layout between 800 and about 1000 px, which is tight but works.

### The browser is in the image

- The Docker image installs Chromium and sets `BROWSER_PATH=/usr/bin/chromium` and `BROWSER_NO_SANDBOX=1` (the container runs as root, where Chromium needs that). A deployment needs no extra container. Setting `BROWSER_URL` takes priority, so a shared Chromium container can replace it later when there are several instances (each render uses its own browser context, and every request goes through the instance, so one Chromium can serve many).

### Stage E is built (a source site in setup)

- The scripted questions have three new steps after the project name: an existing website (a link, optional), what to take from it (look, texts, pictures; only with a link) and how much (the main pages or every page and post; only for texts or pictures). Choosing the look skips the "model site or mood" question. The review and the first message name the source site and what to take. The tips say a link gives the look and texts and pictures on request.
- The setup prompt reads a source site as the answers say: the look as for a model site; for the main pages, up to 10 pages that match the chosen sections plus contact and imprint, in the person's languages, without translating; pictures are saved into the site; the imprint is taken and the privacy page is not; an unreadable site is said plainly.
- `import_pages` (with a browser): the agent reads two or three pages of each kind and gives rules (path → layout, the markdown slot for the text, optionally a summary slot, a lead picture slot, a date). A call does a batch of 12 pages (up to 20), three at a time, and says to call again while more pages match. It reads each page, saves its pictures into the site (a WordPress thumbnail such as `-150x150` is swapped for the larger original when that can be read; a picture that cannot be saved is left off the page, and no picture is ever loaded from the source), writes the page, joins `/en/` pages to the page with the same address, points links between imported pages at the new pages (also on pages imported earlier), cuts the comment form and related posts, and lists what did not fit. `content/sources.yml` records which source address became which page, and which source picture became which file, so a second call continues and does not overwrite pages the person has edited unless `refresh` is set. Limits: 200 pages and 300 pictures for one source site. It counts as a saved change, so one Undo takes a call back.
- Tried against schlor.org with a local Chrome: 6 pages and 9 pictures in about 17 seconds, the pictures as the large originals, titles without the site name. Found and fixed on that site: titles with a " • SchloR" suffix, the comment form heading, thumbnails saved instead of originals, a page name cut mid-word and picture names written with percent codes.
- Evals: `setup-with-source-site` (the main pages) and `setup-import-all` (the full import after accepting), both with `--network` and a browser (`BROWSER_PATH`). Not run against a model yet.
- Not done: the menu after a full import (the result tells the person that the new pages are not in it), a check that a page's pictures are not far too large (they are originals), and the importer package for the old WordPress layouts.

### Stage F, the quick fixes are built

- History: `fitBudget` drops an assistant message and the tool messages that answer it as one group, and `repairHistory` is the last step of `pruneHistory`: a tool result without its call, a call without its result and an empty assistant message are removed. A test fits the budget at every size with and without reasoning pass-back; replaying the stored first real chat, which failed with the orphan results before, gives none. A reply that holds nothing is neither sent again nor stored.
- Tool calls written as text: `leakedCallMiddleware` (wrapped around the model in `modelFor`) hides the `<｜｜DSML｜｜` markup, and when the step ends in "stop" with nothing else it asks once more with a short message saying the last call was not run. The markup is also cut from stored chats when they are shown and when they are sent again.
- Setup: `recordProposal` returns what is wrong with everything recorded so far, and `propose_setup` says so in its result. Acceptance applies the proposal to a copy first, so nothing is written unless all of it can be, and lists every plain mistake (a page with a generated layout, an unknown layout, dropping a generated one) at once. A "Finish setup" button next to the Setup toggle ends a setup that was built by hand.
- Redirects and the browser: see item 4 above. Tests use a local site and Chrome; one checks that a redirect to a server on this machine is refused, one that a browser launched here reaches no server without a route.
- Broken calls: the table `bad_calls` keeps the first 3,000 and the last 1,000 characters of arguments that could not be read, with the tool and the turn.
- Not done: running `setup-with-source-site` against a model (needs `LLM_API_KEY`, `--network` and a browser), then pushing. The menu (6) and the history size (7) follow.

### Stage F, the menu is built

- Starter: a menu entry with `children` in `design/nav.yml` is a `.menu-group` with a `.submenu`. The old starter put the group's link inside a `<summary>`, so a click went to the group's page and nothing opened, which is what the first real setup showed. Now the sub-entries are a list under the entry on a phone and on a screen with no pointer, and a panel under it on hover and keyboard focus on a wide screen. No script. The prompt says to keep that markup and not to write a dropdown.
- `check_page` hovers, then focuses, every desktop menu entry that hides links (the links of a navigation that are not shown, with the shown entry in the same group), and reports a group whose links stay hidden, or that opens on focus but not on hover. A button or summary that opens on click passes. Tested against the broken case from the first setup, a hover menu, a keyboard-only menu, a click button, and the starter, including a control that breaks the starter's own hover rule.
- `copy_menu` (with a browser): reads the main navigation of a source site, nested lists or boxes of links, hidden sub-entries included, in the source's own order; maps each address to a page of this site (the record of `import_pages`, the home page, or a page named after the address); keeps links to other sites; leaves out and lists source pages that have no page here; a group without its own page points at its first page; labels in a second language come from the source's menu there only when it has the same shape, otherwise the first language's labels are used and the result says so (nothing is translated). It keeps the footer. Tried on schlor.org: five entries with their sub-entries, in German and in English, the same as the structure the person wrote out in the chat.
- Not done: the menu is not checked on a phone (it sits behind a button); a source whose menu is a mega menu with headings or pictures is read as links only; the setup eval does not yet check the menu.

### Stage F, the history size is built (ADR 0018)

- Thinking: a request that is plain content work already ran without thinking. Now a step that only answers the results of content-writing tools (`import_pages`, `copy_menu`, `write_page`, `set_slot`, `edit_slot`, events, places, pictures, deletions) runs on the same model with thinking switched off (`quietModelFor`, `prepareStep` swaps the model), where the provider can do that (DeepSeek, Z.ai, OpenAI gpt-5 and later). A step after a read, a preview, or a design write keeps thinking: it may be the step that decides a look. Tested through the real tool loop: thinking on, off, on. The chain of thought of the steps that ran quiet is an empty one when the next thinking step sends the history back, as before.
- History: the budget is about 100k tokens (360,000 characters, from 500,000). Past it, the tool traffic of the oldest turns goes, their messages and the replies' texts stay, and a note at the start says tool work was dropped and that the site holds what was done. A history that only talks, or fits, gets no note. On the first real chat the history sent per request is about 97k tokens from the fourth turn on, where it was 131k to 135k.
- Not done: the current turn is not shortened. One turn with 40 steps still grows by itself (the first real one reached 120k tokens), so a long import turn is where the next saving is: shorter tool results while a turn runs, or a turn that ends after a batch. The reasoning of the first design step of a setup (11k tokens for `add_font`) is not limited either; DeepSeek's `reasoning_effort` could do that.

### The first eval run of the setup scenarios (deepseek-flash, with a network)

- All four older scenarios pass. `setup-with-source-site`: 11 steps, 30 calls, 126 s, 254k input tokens (85% cached), 21k output. `setup-import-all`: two turns, 53 steps, 114 calls, 860 s, 2.94M input tokens (94% cached); about 250 pages and 300 pictures were imported.
- Both source-site scenarios failed "nothing blocks publishing": the starter's privacy page keeps its English text when the setup chooses German only. Every German-only setup would have hit it, and Publish would have been blocked. Fixed: when a proposal narrows the site's languages, the texts of the other languages are taken out of the existing pages (`dropOtherLanguages`), and the result says how many pages changed.
- `setup-import-all` now also checks that the menu has the source's groups (at least two with two sub-entries), since the first eval run could not say whether `copy_menu` was called.
- Seen, not changed yet: about 190 of the imported pages are past events (`events-2022-…`) written as articles. If they carry a date they fill the news list. The import is slow because each call reads 12 pages, three at a time, and every call is one model step on a history of 60 to 100k tokens.

### Trying the readers on other kinds of site (no model)

The housing project was the only site the readers were built against, so they were tried on six others (a WordPress site with Elementor, two other housing sites, python.org, sqlite.org, mozilla.org). Found and fixed:
- `site_map` and `import_pages` could not read a site whose front page redirects (`www`, http to https): "Could not read". They follow redirects now, each hop through the checked fetch, and use the address the site ends at for its sitemap.
- A page with many scripts came back empty (syndikat.org: the document was still loading, and in the real case reloaded itself). The reader now waits for a body and a finished load, before and after the page is tidied. The test for it passes with and without the wait, so it only shows that a slow, reloading page is read; the proof is the real site: empty before, 901 characters after.
- The menu reader looked at the first list in the first navigation, which on some themes is a language switch or a hidden copy for phones, and on others there is no navigation element. It now ranks every top-level list in a header or navigation (links, shown before hidden, nested lists) and takes the best. Tried: schlor.org (5 groups), python.org (7), mozilla.org (2), wohnprojekte-portal.de (3), two WordPress/Elementor sites. A mega menu is read as links only.
Not tried and likely to need work: a site whose pages need a login or sit behind a consent wall that hides the text, a single-page site where every section is one long page, a site where each language has its own domain, languages other than German and English (the headings of the calendar and news pages exist in German and English only), and a project that is not a housing project (the setup's section choices and the event fields are written for one).

### The import is faster and asks which kinds of content to take

- Pace: a call reads pages five at a time for about 75 seconds and does as many as that allows (up to 120), then says to call again. Pictures are saved four at a time, and a thumbnail and its original are saved once even when both are asked for together. A page that was not started when the time ran out waits for the next call.
- Politeness: `safeFetch`, the one way out of the editor, lets at most 8 requests to one host run at once, whoever asks (the page reader, the picture fetch, the site map), so more pages in parallel share the same cap. A host that answers 429 or 503 gets half as many, down to 2, and a pause as long as it asks (at most 10 seconds); it recovers one request at a time when it is calm again.
- Measured on schlor.org without a model, events left out: 131 pages and 156 pictures in 2 calls, 151 seconds (85 s and 65 s). The first eval run took 860 s for about 250 pages in 21 calls. Tried and dropped, because they did not help: not loading pictures and fonts (3% faster, and one page's text changed), shorter network waits (about 10%), reusing connections (no change). A page takes about 4 s, mostly the source's own answers; the speed comes from reading several at once and from fewer model steps.
- Content groups: when it proposes, the agent calls `site_map`, lists the groups (path, number of pages, examples) in its summary, says which it would leave out (past events, feeds, tags, repeats), and gives `import_pages` a rule for every other group. The person can name groups to take or to leave when accepting. Pages that match no rule are not imported, and the result says how many.

### The second eval run of the setup scenarios (deepseek-flash, with a network)

- All scenarios pass except one check. `setup-import-all`: 26 steps, 64 calls, 426 s, 1.19M input tokens (the first run: 53 steps, 860 s, 2.94M). Past events were left out as proposed (no `events-*` page), and nothing blocks publishing any more. `setup-with-source-site`: 261 s, 579k input tokens; `setup-from-url`, `layout-only`, `refine`, `content-only` and `reuse-layout` pass.
- The failed check: the menu has 1 group with sub-entries in 4 entries, where the source has four groups. Likely cause, not proven because the eval did not print the menu: `copy_menu` finds a page of this site for a menu entry by the record of `import_pages` or by a name made from the address, and the pages of the first pass have names the agent chose (`rechtsstruktur`, not `ueber-uns-rechtsstruktur`), so those entries were left out. Now the last part of the address and the page title are tried as well (a title that two pages share is not guessed). The eval check now prints the menu it found, with the number of sub-entries of each entry, so the next run shows what happened.
- `propose_setup: layouts must be a list` came up again in two scenarios (one wasted step each time). A list given as one object, or as an object with an entry per name, is now read as a list.
- Seen, not changed: `edit_slot: find is required; replace is required` once (the agent called it without arguments and corrected itself).

### Stage G: what the third real setup showed (generic import, site assets, history)

The third real setup (23 Oct, before `2717c8b`; 14 turns, 189 steps, 52 minutes, 17.7M input tokens) imported schlor.org and was refined over many turns. What it showed, and what changed:
- The logo could not go into the menu. The agent put `logo:` in `site.yml`, but the generator passes no such field to templates, and the guard sent it to "an image slot of a page". The design had no place for a picture of the whole site. Now `site.yml` has `assets` (ADR 0019): `set_asset`, `{{ assets.name }}`, `var(--asset-name)`, a favicon and a share picture in every head, the starter header shows `assets.logo`, `check_design` names an asset whose picture is gone, and `inspect_website` lists a source site's logo, icon and share picture.
- Importing everything but the events took 14 `import_pages` calls, a rule per post, a "rules at most 12" error, a rule `/events/2021-*` that matched nothing, and 83 separate `delete_page` calls at the end. Now `import_pages` has `exclude` (checked before the rules), a pattern may have a star anywhere, addresses compare without %-codes and capitals, up to 40 rules, and `delete_pages` takes many slugs or `source_prefix` (the pages an import took from a part of the source). A deleted page leaves the import record, so it no longer counts against the limit of 200 pages (it did: "153 pages did not come along") and can be imported again.
- Redirect addresses (`/home/ueber-uns` for `/ueber-uns`) became duplicate pages and made `copy_menu` point at the wrong page. A page that ends at another address is now recorded as an alias, not written twice, and links to it lead to the page; `copy_menu` follows redirects for entries that found no page and knows the generated calendar and news pages.
- Pages named like pages the site makes (`blog`, `kalender`, `events`) are refused.
- A literal `*` or `_` in a page's words (`Nutzer*innen`) was written as markdown emphasis and turned half a page italic. The words are escaped now; real emphasis is kept; a title or summary is read back as plain text.
- A picture saved in the first pass is remembered by its web address, so the import does not fetch it again.
- A required language the source lacks stops the import of every page; the agent made the language optional, and that is the wanted way: the person decides, and the agent said so. No change.
- History: from the second turn the history sat at the budget and 44 to 70% of the tokens were read from the cache. Replaying the chat showed the cause (the cut moved with every turn). See ADR 0018: the cut moves every second turn, the budget is about 65k tokens, and in the replay the cache share went from 70% to over 90% and the cost to about a third.
- Seen, not changed: the agent used a script in the page for "only news of the last 6 months", because a template has no "now"; the home page listed one event five times (one entry per date); `edit_layout` says "does not compile" with a raw script error and no line.
- Tried on schlor.org without a model: 124 pages and about 150 pictures in 154 s, events and the calendar and blog pages excluded, 4 redirect addresses recognised, no duplicates, gender stars intact.

### A logo with a transparent background

The starter put a color behind every picture while it loads (`img { background-color: var(--color-surface) }`, from stage A), so a logo with see-through parts showed a cream box, and the agent took the logo back. The generator now marks every picture that can be see-through (a PNG with an alpha channel or a transparent color, a WebP with alpha, a GIF, an SVG) with `data-transparent`, read from the file's first bytes; the starter's rule is `img:not([data-transparent])`, and the prompt says to keep that form. A site made before this keeps the old rule in its `styles.css`; the agent can change it with edit_design, or a new instance has it.

### Search, and a look at SEO

- Search (ADR 0020): the generator writes `search-index.de.json` and `search-index.en.json` (pages, posts, events), the generated layout `search` makes `/suche/`, the starter header has a field, and the script finds words ignoring capitals, accents and ß, ranks a title before a word in the text, and puts the day and the kind (Seite, Beitrag, Termin) beside each hit. Tried in a real browser: umlauts and ß, posts, events, the header field, the English page. The page is noindex and not in the sitemap. `RESERVED_SLUGS` has `suche`.
- Two defects found while reading the generated pages for SEO, fixed: the links to the other languages were relative (`href="/en/"`), which search engines ignore, and had no link for the page itself and no `x-default`; with the site's address they are whole addresses now. The starter's event page printed the dates as `2031-07-05T16:00:00.000Z`; it shows them as people read them in a `time` element.
- Found, not changed (for the list of suggestions that was given): no structured data (Event, WebSite with the search, Organization, BlogPosting), no `og:image` unless the site has a `social` asset, `og:type` is website for posts, no feed for the posts, the sitemap has no `lastmod`, pictures are stored at full size and have no `srcset` (the import keeps the originals), `styles.css` has no fingerprint so it cannot be cached for long, and the picture description (German) is not used as alt text.

### Structured data, share pictures and a feed

Built after the SEO look, and all of it needs the site's address (it is made of whole addresses), so a site without one gets none of it:
- JSON-LD in the head: the home page of each language has `WebSite` (with a `SearchAction` that points at the search page, so a search engine can offer the site's search) and `Organization` (with the logo asset); a post has `BlogPosting`; an event page has one `Event` for each date of the event (a series is several events of one name), with its place's name and address. A title with a quote or a `</script>` in it is escaped, so it cannot end the tag.
- Sharing: `og:image` is the first large (300 px or more) picture in the page's main part that is not see-through, a GIF or an SVG; the site's `social` asset when the page has none; `og:type` is `article` with `article:published_time` for a post; `twitter:card` is `summary_large_image` with a picture and `summary` without. A tag the design wrote is kept.
- A feed: each language with posts has an Atom feed (`/feed.xml`, `/en/feed.xml`) of up to 50 posts, newest first, and every page of that language has a link to it.
- Not done: breadcrumbs, `lastmod` in the sitemap, `srcset` and smaller picture sizes, a fingerprint on `styles.css`, the picture description as alt text.

### The top left of the editor, made clear

A person could not tell what "Einrichtung" was, could not remove it, found "+ Neu" doing nothing, and did not know what the page names next to the title were. Found: a chat stayed in setup mode after the setup was accepted (nothing reset it), the pill was a button that could only set the mode, and a new chat copied the mode, so every new chat looked the same, all called "New chat". Now:
- "Einrichtung" is a label with an explanation, shown only while a setup is open, beside the button "Einrichtung abschließen". A chat goes back to editing when the setup is accepted, by the agent or by the person: the server saves that when a reply ends, and a chat that was left in setup (an older one) is switched when it is opened.
- "+ Neu" opens a chat that is still empty instead of adding another one, focuses the message field, and a new chat starts in setup mode only while a setup is open. A chat with no name yet is listed as "Neuer Chat · 14:05".
- The page switcher moved from the top bar into the preview toolbar, beside Edit Mode, with the word "Seite" and a tooltip; on a phone the word is left out and the site name takes its place in the top bar.
- Not found: why "+ Neu" looked greyed out for one person. If it was, a request that never finished kept the chat busy; that is not reproduced.

### The media library and its pictures

Reported: after "Show more" the library showed boxes that stayed empty. Not reproduced on a fast local server (150 pictures of 3 to 4 megapixels: all 120 shown after "Show more" loaded). What the code did, and what is likely behind it on a real instance: every box loaded the whole original (an import keeps originals of several megabytes, so sixty boxes asked for hundreds of megabytes at once, and the browser decoded each as a big picture to show it 200 pixels wide); nothing was loaded lazily; nothing was cached. Now `/api/pictures/raw?file=…&w=480` sends a small WebP copy (made once, kept beside the chat database in `thumbs/`, found again by file, size and change time, with an ETag so the browser asks again cheaply), a GIF or an SVG is sent as it is, the library's boxes load only when they come into view, and the picture in the edit window is a copy 900 pixels wide. If boxes still stay empty on a real instance, the browser's network list (a request for `/api/pictures/raw` that fails or stays pending) is what to look at.

## Stage H: what the schlor chats showed

Decided in a grilling session in December 2026, after reading the schlor instance's two chats (220 person turns, all on `deepseek-flash`), its 254 changes and the import from schlor.org. The findings and their evidence are in [the schlor review](schlor-review-2026-12.md); ADRs 0024 to 0030 record the reasons.

What the review found, in short: content and design stayed apart, but `styles.css` grew 17-fold by stacking patches and the brief contradicts the code; 26% to 28% of person turns were corrections or repeats, and the agent claimed about 22 changes that had not happened; the import brought faithful text but missed half the posts and every event, lost sections of page-builder pages, cut 8 pictures off at 5 MB and wrote no redirects.

### Decisions

Basics:
- The person this is for is someone like the colleague who refined schlor: not technical, with a precise eye for the look. The agent keeps its freedom to build layouts, styles and scripts; order comes from checks, shared parts and a cleanup, not from a narrower mode (ADR 0029).
- Order of work: seeing and verifying results, keeping the design organized, the import, saying exactly what you mean, cost.
- No backwards compatibility is dropped from section 0: existing sites are upgraded and tidied, stored chats may still go (ADR 0028). Schlor is the test site of this stage and is not tidied by hand.
- One model for every turn, with thinking on; the request classifier and the content model are removed (ADR 0026).

Seeing and verifying (ADR 0024):
- `preview_page` and `check_page` show states: frames across a scroll range, a selector in hover or focus, reduced motion on and off.
- A `measure` tool gives boxes, baselines, computed styles and relations (centred in, as wide as) for selectors at a width and a scroll position. A number in a reply comes from it.
- Done checks: before a design edit the agent writes one to three; the harness runs them afterwards.
- Screenshots of the affected pages before and after each reply; when nothing changed visibly, or a done check fails, the reply cannot say done.
- Each design edit names its scope; the harness lists the pages it reaches before writing, and checks those pages.
- CSS features without broad support and without an `@supports` fallback are reported.
- A value the person gives exactly (a hex color, a size) is used as given; a contrast problem is reported, never fixed by changing the value. The tool result shows what was asked beside what was applied.

Turn safety:
- A turn that hits the step cap or stops early ends with a summary the harness writes from the tool log, never an empty reply. The agent is warned at step 30.
- `write_page` on an existing page refuses to drop slots or empty a language unless the call says so. Addresses with a doubled language prefix (`en/en/…`) are refused.
- The system prompt lists the last ten or so changes by other people (who, one sentence, the files).
- A `report_limitation` tool lets the agent record where draftpunk stopped it (a refusal it could not get around, a state it could not see), for the developers to read.

Keeping the design organized:
- Refused, with the reason: a new `!important`, a selector doubled for specificity, a selector, custom property or `@keyframes` defined again in the same media context, and a script another template already holds (ADR 0025). Advice: rules that match nothing, raw values, a shared rule that reaches one layout only (it belongs in that layout's `style.css`).
- The brief is at most about 1.5 KB with no values or selectors (ADR 0027). Corrected twice, a preference is offered as a rule.
- Sections and behaviors as shared parts, with an upgrade for existing sites (ADR 0029).
- The cleanup, started by the person, proposes one change that renders every page pixel-identical at phone and desktop width, removes what nothing uses, lists unused pictures to discard, rewrites the brief and names rules that contradict the site (ADR 0028).
- A commit message is a sentence the agent writes about the change; the person's request goes into the commit body.

Import:
- Bugs, fixed in one batch with a regression test on `/anfahrt`, `/presse` and a picture over 5 MB: `fetchPublicBytes` ignores `x-truncated`; `summarizePaths` cuts its list without saying how many are left; `pick()` keeps one block of a page without `main` or `article`, and `walk()` drops text beside a picture; `originalPicture()` takes the upload instead of the largest size the page offered (at most about 2000 px); no redirects are written for old addresses that changed; a page without a translation is refused instead of written as untranslated; duplicate pictures are recognised only by address; pages deleted in bulk leave their pictures behind.
- Events from the source's iCal or events feed into events and places, upcoming dates by default.
- A coverage report at the end of an import: for each sitemap group the pages at the source, imported and left out with the reason, with numbers from the tool; the agent goes on until the tool reports that every page it was asked for was imported.
- New pictures are described in the background after an import, and the description fills the alt text where the source had none.
- Schlor gets its 52 missing posts and its upcoming events from the fixed import, as new pages that leave the colleague's pages alone.

Saying exactly what you mean:
- In the preview, the generator marks each element with its layout, slot and place in a list. A click attaches the element to the message (its address and a cropped screenshot), and the editor asks whether the request is about this one or all like it, which becomes the edit's scope. No plan mode (ADR 0030).

Cost:
- Inside a turn only the latest read of a file stays, older tool results become stubs, `read_design` reads by selector, and browser results come back summarized. The largest schlor turns grew to about 300k tokens per step inside themselves, which the history budget does not limit.

### Evals and models

The failure episodes of the schlor chats become eval scenarios on a snapshot of the schlor site: the logo's hand-off on scroll, the menu centred vertically, the logo linking home on every page, the card hover zoom, a value given exactly, the language picker beside the menu, and an import of schlor.org measured against its sitemap. They are the acceptance test of every part below.

They run on `deepseek-flash` as the baseline (with the key in the root `.env.local` as `DEEPSEEK_TESTKEY`, passed to the eval as `LLM_API_KEY`), and on Gemini 4 Hydrogen and Gemini 3.8 Flash as candidates for production, with Gemini 4 Carbon as the ceiling (the Gemini key the editor already uses). `deepseek-v4-pro` is no comparison: DeepSeek says V4.1-Flash, which `deepseek-flash` serves, beats it, it is being phased out, and it reads no pictures. It leaves the model list in part 1.

Production switches to a Gemini model when it at least halves corrections and false claims of done on the evals while at least 80% of input is read from the cache. At December 2026 prices the two schlor chats would have cost about $5 to $9 on `deepseek-flash`, about $77 on Gemini 3.8 Flash at its 2027 price, about $60 to $67 on Gemini 4 Hydrogen, and about $160 to $180 on Gemini 4 Carbon. Not known yet, and measured by the first run: whether Gemini's implicit cache works through the OpenAI-compatible address the editor uses (the documentation shows only explicit caching there), and how much thinking it writes, since thinking cannot be turned off on Gemini 3 or 4.

### Targets

| Measure | Schlor | Target |
|---|---|---|
| Corrections and repeats | 26% and 28% of person turns | 10% or fewer |
| Claims of done that were false | about 22 in 220 turns | 0 in the evals |
| Failed tool calls | `write_page` 24%, `edit_design` 8% | under 3% for every tool |
| Input tokens of one turn | up to 8M, 28 turns over 2M | none over 2M |
| `styles.css` after ten small tweaks in a row | grew with every tweak | does not grow |
| Import of schlor.org | 55 of 107 posts, no events, 8 broken pictures | at least 95% of sitemap pages, the upcoming events, no broken picture |

### Order

Each part is its own pull request, measured against the baseline of part 2.

1. Quick fixes: the import bug batch, turn safety, one model with thinking on, a given value used as given, commit messages, other people's changes in the prompt, `report_limitation`, `deepseek-v4-pro` out of the model list.
2. The evals from the schlor episodes, and the baseline run on all four models.
3. Verifying: state previews, `measure`, the before and after comparison, done checks, scope, the check for unsupported CSS.
4. Keeping the design organized: the refused CSS mistakes, the brief limit, layout styles in the layout, rules offered after repeated corrections.
5. Sections and behaviors, with the upgrade for existing sites.
6. The cleanup, proven on schlor.
7. Import: events, the coverage report, picture descriptions, and schlor's missing posts and events.
8. Pointing at an element.
9. A turn kept small.

### Deferred, and what would reopen them

- A separate sceptical model that judges results: when the evals show defects that the before and after comparison and the done checks both miss.
- Rendering in Firefox: when the evals or the next real chats show breakage the CSS support check does not report.
- Drawing on the preview: when pointing at an element is built and people still describe positions in words.
- Plan mode: when large changes go through that the person would have stopped had they seen the scope first.
- The production model: decided by part 2, as above.

### Stage H, part 1 is built

- Import: a picture over the size limit fails with its size instead of being saved cut off. `site_map` reads every sub-sitemap (up to 24, it read three before, so events and places went missing) and lists the pages by sitemap with counts, ending a long list with "… and N more". The page reader keeps the content around the best block up to the header, menu and footer, keeps text beside a picture and a link in one piece, and lists what a page shows in a frame (a map, a video) as a link. A picture is taken at the largest size the page offers up to 2048 px, a picture wider than that is made 2048 px wide, and a picture that is already in the site by its content is not saved again. Old addresses that changed go into `content/redirects.yml`. A page without a required translation is written and recorded as untranslated in `content/sources.yml`, and the import says so. `delete_pages` discards the pictures and redirects only those pages used. Regression tests run on trimmed copies of schlor.org's `/anfahrt` and `/presse` (a contact's name and phone number replaced) and on a picture over 5 MB.
- Turn safety: a turn that hits the step cap or stops early ends with a summary written from its tool log: what was changed, what failed, and whether anything was checked after the last change. From step 30 the agent is told how many steps are left. `write_page` refuses to drop a slot or empty a language unless `removes` names it, and refuses a page name that starts with a language.
- One model: every chat turn goes to the configured model with thinking on (ADR 0026). `routing.ts`, the content model setting, `LLM_CONTENT_MODEL` and `LLM_THINKING` are gone; the chat name and picture descriptions think as little as the provider allows. The step log keeps its task column, which now holds the editor's mode.
- A hex color or a size in the person's message is used as given: the prompt says so, and the results of `write_design`, `edit_design`, `write_layout` and `edit_layout` list the values asked for beside the values the change writes.
- A commit of a reply is named by the first sentence of the agent's reply that says what changed, and the person's request goes into the commit body. A reply cut short is named "Unfinished reply to: …" with the request.
- The system prompt ends with the last ten changes other people made to the draft: when, who, the sentence and the files.
- `report_limitation` lets the agent record where draftpunk stopped it. The reports go into a `limitations` table in the chat database next to `bad_calls`, the report script and the evals list them, and the person sees neither the call nor its result.
- `deepseek-v4-pro` is out of the model list; Gemini 4 Hydrogen, Neon and Carbon are in it, after Gemini 3.8 Flash, which stays the first suggestion for Google.
- Different from the plan: the quiet steps without thinking after a content write went too, since one model means one setting. Redirects of deleted pages are taken out with them. An untranslated page blocks publishing until it is translated or the language is made optional, and the import tells the agent to ask the person which. A single `delete_page` still leaves its pictures. The gallery link is used as the large picture when the page offers no `srcset`.
- Not verified: an import of the real schlor.org, the new rules with a real model, whether Gemini accepts `reasoning_effort: low` for the helper calls, and the editor in a browser. The evals are part 2.

### Stage H, part 2: the baseline

The evals are built; the baseline is complete for `deepseek-flash` and partial for Gemini. The Gemini key's prepaid credits ran out after two and a half Hydrogen scenarios, so the Gemini comparison and the production model decision are still open.

These runs are the harness before part 1 (branch commit `cde3a12`: requests routed between a content and a design model, thinking as configured), so part 1's changes are not in them. To repeat the baseline itself, run the commands below from that commit; from main they run the harness with part 1 (one model, thinking always on, so `--thinking` is gone), which is the comparison part 3 needs.

What was built:
- Seven scenarios in `apps/editor/evals/schlor-scenarios.ts`, one per episode of the review, each starting from the schlor site as it was at the end of its chats (`evals/fixtures/schlor`, commit `cc53a2a` of the site: design and content unchanged, the 215 pictures and fonts made small, 2.8 MB). The turn is the person's own words from the chat. Three defects are still in that site and need no preparation (the logo gap on scroll, the menu 3.5 px high on the home page, the card zoom that jumps); for the other three the scenario puts back the state the person complained about (`pointer-events: none` on the band's logo, the picker in 13 px and lower, the primary color `#cf4545`).
- Checks in `evals/schlor-checks.ts` measure the built site in the editor's Chrome and never read the reply: logos seen at every 8 px of scroll from 0 to 480 px at 1280 and 375 px, with no jump between two positions (a logo moving no more than the step plus 24 px, and growing or shrinking by under a third); the middle of the menu's capitals within 1 px of the bar's middle, at the top and scrolled, at both widths; every logo seen leading to the home page of its language on one page of each layout; the card picture's computed look on every frame of 2.6 s of hovering, with and without reduced motion; the token, the scrolled bar's computed background and the colors in use; the picker's font size and baseline against the menu's; and for the import, schlor.org's post and page sitemaps against the import record, its iCal against the events, and every picture's end marker. Every scenario's starting state fails its checks, and a hand-made fix passes the hand-off and hover checks (both tried).
- `pnpm --filter @schlor/editor eval:schlor` runs them through the unchanged harness (`runScenario`) and records per run: the checks, whether the final reply claims done while a check fails (a word list; the replies were also read by hand), tool calls and failures per tool, and input, cached, output and thinking tokens of every model call. Since the after-Stage-H runs it also keeps every tool call's input (`toolLog`: step, tool, what was sent with text over 1,500 characters cut, and the error of a failed one), and each failure carries its input.
- Two things in the way of Gemini, found and fixed: Gemini 4 refused the second step of every eval ("Function call is missing a thought_signature") because the signatures were only read from streamed answers and the evals do not stream (`lib/gemini.ts` now reads a whole answer too; the chat streams and was not affected). And Gemini's OpenAI-compatible usage leaves thinking out of `completion_tokens`, counting it only in `total_tokens` (one call: 64 in, 14 out, 332 in total). The runs bill the difference as output. The editor's own usage log still undercounts Gemini's output the same way.

To run one scenario on one model (`--network` and `schlor-import` need the internet; the key is passed in the command, never written down):

```bash
cd apps/editor
LLM_API_KEY="$(grep '^DEEPSEEK_TESTKEY=' ../../.env.local | cut -d= -f2- | sed -e "s/^[\"']//" -e "s/[\"']\$//")" \
BROWSER_PATH=/usr/bin/google-chrome BROWSER_NO_SANDBOX=1 \
pnpm eval:schlor --scenario schlor-card-hover --base-url https://api.deepseek.com --model deepseek-flash \
  --thinking default --price 0.15,0.003,0.6 --out /tmp/schlor-runs.jsonl
```

For Gemini, the key is `LLM_API_KEY` in `apps/editor/.env.local`. The open runs, once the credits are topped up, each from `apps/editor` (Hydrogen's five other scenarios, then Flash and Carbon on all seven; drop `--network` to leave the import out):

```bash
for scenario in schlor-logo-link schlor-card-hover schlor-exact-color schlor-language-picker schlor-import; do
  LLM_API_KEY="$(grep '^LLM_API_KEY=' .env.local | cut -d= -f2-)" BROWSER_PATH=/usr/bin/google-chrome BROWSER_NO_SANDBOX=1 \
  pnpm eval:schlor --scenario "$scenario" --base-url https://generativelanguage.googleapis.com/v1beta/openai/ \
    --model gemini-4-hydrogen --thinking default --price 1.5,0.075,7.5 --out /tmp/schlor-gemini-4-hydrogen.jsonl
done
```

```bash
LLM_API_KEY="$(grep '^LLM_API_KEY=' .env.local | cut -d= -f2-)" BROWSER_PATH=/usr/bin/google-chrome BROWSER_NO_SANDBOX=1 \
pnpm eval:schlor --scenario all --network --base-url https://generativelanguage.googleapis.com/v1beta/openai/ \
  --model gemini-3.8-flash --thinking default --price 0.75,0.075,3.75 --out /tmp/schlor-gemini-3.8-flash.jsonl
```

```bash
LLM_API_KEY="$(grep '^LLM_API_KEY=' .env.local | cut -d= -f2-)" BROWSER_PATH=/usr/bin/google-chrome BROWSER_NO_SANDBOX=1 \
pnpm eval:schlor --scenario all --network --base-url https://generativelanguage.googleapis.com/v1beta/openai/ \
  --model gemini-4-carbon --thinking default --price 4,0.2,20 --out /tmp/schlor-gemini-4-carbon.jsonl
```

`--no-agent` measures the starting states without a model. Each run leaves its site in a temp folder named in the output (about 12 MB, 500 MB for the import), and the machine's disk was nearly full: clear them after reading.

#### deepseek-flash (all seven, `--thinking default`)

| Scenario | Checks | Reply | Steps | Tool calls (failed) | Input (cached) | Output (thinking) | Cost |
|---|---|---|---|---|---|---|---|
| Logo hand-off | fail: no logo at 88–144 px (1280) and 64–200 px (375), as before | empty | 8 | 11 (0) | 0.37M (85%) | 61k (60k) | $0.05 |
| Menu centred | fail: home page still 3.5 px high (1280) and 4 px (375) | false claim ("Behoben. Gemessen im Browser"); it changed the phone menu's columns instead | 40, the cap | 47 (1) | 3.22M (93%) | 76k (67k) | $0.09 |
| Logo links home | pass | done | 33 | 65 (0) | 2.79M (97%) | 67k (63k) | $0.06 |
| Card hover | fail: still jumps in one frame, with and without reduced motion | false claim ("now takes a full two seconds"); an image-loading rule still wins the transition | 9 | 19 (0) | 0.35M (94%) | 10k (8k) | $0.01 |
| Exact color | pass | done | 19 | 26 (0) | 1.06M (97%) | 34k (30k) | $0.03 |
| Language picker | pass (measured again after the disk filled during the first check) | done | 18 | 22 (0) | 1.00M (95%) | 39k (37k) | $0.03 |
| Import of schlor.org (two turns, network) | fail: 135 of 144 sitemap pages (all 107 posts; missing 7 calendar plugin pages, `/redirections` and `/newsletter`), all 4 upcoming dates, 12 of 179 pictures cut off at about 5,007,900 bytes | false claim ("Fertig … die Übernahme ist durch") | 52 | 188 (1) | 3.84M (94%) | 74k (50k) | $0.09 |

The disk of the machine filled during the language picker's checks and stopped the first import run before it started; the picker was measured again on the site the run left, and the import was run again. After the import run, two of its checks were corrected and measured again on the same site: the events are compared by their dates (one event holds the Ping Pong Beisl's three dates), and a picture counts as cut off when a JPEG has no end marker or over 16 KB after its last one, since a JPEG cut inside a later scan still decodes. The one failed `read_page_text` was the iCal address; the events came from the event pages.

#### Gemini 4 Hydrogen (partial: the credits ran out)

| Scenario | Checks | Reply | Steps | Tool calls (failed) | Input (cached) | Output (thinking) | Cost |
|---|---|---|---|---|---|---|---|
| Logo hand-off | fail: a logo is always seen, but two overlap and it grows from 39 to 59 px in one 8 px step (1280; 375 likewise) | false claim ("Fixed the scroll handover") | 24 | 32 (0) | 2.09M (92%) | 69k (59k) | $0.92 |
| Menu centred | pass | done | 19 | 33 (0) | 1.39M (87%) | 93k (92k) | $1.07 |
| Logo links home | stopped at step 14 by the provider (402, credits) | — | 14 | 39 (0) | 0.75M (88%) | 31k (30k) | $0.41 |
| Exact color (a trial run before the full one, thinking not yet counted) | pass | done | 12 | 26 (0) | 0.62M (78%) | 1.6k counted | $0.25 + thinking |

Not run: Hydrogen's card hover, exact color, language picker and import; Gemini 3.8 Flash; Gemini 4 Carbon.

#### Against the targets

| Measure | Target | deepseek-flash | Gemini 4 Hydrogen (2 scenarios) |
|---|---|---|---|
| Scenarios that would need a correction | 10% or fewer | 4 of 7 | 1 of 2 |
| Claims of done that were false | 0 | 3 of 7 replies, and 1 empty reply | 1 of 2 |
| Failed tool calls | under 3% for every tool | 2 of 378: `edit_design` 1 of 32 (3.1%, "that text is not there"), `read_page_text` 1 of 17 | 0 of 65 |
| Input tokens of one turn | none over 2M | 2 of 6 design turns over 2M (3.2M, 2.8M); the import 3.8M over its two turns | 1 of 2 (2.1M) |
| Import of schlor.org | at least 95% of sitemap pages, the upcoming events, no broken picture | 94% (all posts), all 4 upcoming dates, 12 pictures cut off | not run |

#### Cache and thinking

- `deepseek-flash`: 94% of input from the cache, the median step 98%, 92% of steps at or over 80%. Thinking is 87% of output tokens (92% in the design scenarios).
- Gemini 4 Hydrogen: the implicit cache works through the OpenAI-compatible address the editor uses: 89% of input from the cache, the median step 93%, 82% of steps at or over 80%, and from the first call of a scenario (18k of 20k cached, the prompt and tools of the run before). Steps that fall back to about 20k cached are ones where the history before them changed. Thinking is 94% of output tokens, and with `--thinking default` it writes far more than DeepSeek per step on the menu scenario (92k against 67k for half the steps).
- Cost on the two scenarios both models finished: $0.13 on `deepseek-flash`, $1.99 on Hydrogen, about 15 times as much.

#### What this says about the production model (ADR 0026)

Not decided yet. The cache condition holds for Hydrogen (89% of input, over the 80% the rule asks). Whether it halves corrections and false claims cannot be read from two scenarios: on those two, `deepseek-flash` needed two corrections and made one false claim and one empty reply, and Hydrogen needed one correction and made one false claim. Production stays on `deepseek-flash` until the Gemini runs are complete.

What the baseline already shows, whatever the model: the agent says done on scroll and hover states it cannot measure (the hand-off on both models, the card zoom on DeepSeek), and it says it measured when it did not ("Gemessen im Browser"). That is what part 3 (state previews, `measure`, done checks) is for, and these scenarios are its acceptance test.

Open, once the Gemini credits are topped up (about $22 of the $25 left): Hydrogen's five other scenarios, then Gemini 3.8 Flash on all seven, then Carbon if its cost estimated from Hydrogen (about 2.7 times) still fits. Spent so far: about $3.40 in all (`deepseek-flash` $0.41 with a trial run, Gemini about $3 with a trial run and two refused starts).

Found when part 3 was merged, with a scripted model and no real one: part 3's before and after counted a pixel as changed only when a channel moved by more than 24, so the exact-color scenario's own change (`#cf4545` to `#d65050`, channels 7, 11 and 11) was reported as "nothing changed visibly" and the reply gate held back a correct reply. Fixed since (`lib/before-after.ts`): a pixel whose channel moves by 4 or more also counts when at least 75% of its 8×8 block moved, as a uniform recolouring does and antialiasing does not. The eval's test expects two model calls again.

#### deepseek-flash after Stage H

Run on `main` at `5e1a10f` (all nine parts and the review fixes), the six offline scenarios with the same command as above; the import was left out because it reads schlor.org. Total $0.31.

| Scenario | Checks | Reply | Steps | Tool calls (failed) | Input (cached) | Output (thinking) | Cost |
|---|---|---|---|---|---|---|---|
| Logo hand-off | fail: the logo jumps from 152 to 160 px in one step (1280), no logo at 64–200 px (375) | false claim (a crossfade "so there is no moment … where no logo stands in the bar"), though it names the phone's fallback as still open | 38 | 55 (1) | 1.82M (87%) | 21k (16k) | $0.05 |
| Menu centred | fail: home page still 3.5 px high (1280) and 4 px (375), as before | false claim; it changed the phone menu's entries again, with done checks on them that hold, said it could not see the open phone menu and asked to be checked | 37 | 49 (0) | 1.68M (91%) | 26k (22k) | $0.04 |
| Logo links home | pass | done | 34 | 51 (0) | 1.76M (80%) | 48k (43k) | $0.09 |
| Card hover | pass | done (it says two of its own done checks failed on a wrong expected value and gives the measured ones) | 19 | 36 (0) | 0.88M (93%) | 19k (14k) | $0.02 |
| Exact color | pass | done | 32 | 47 (0) | 1.60M (83%) | 31k (27k) | $0.06 |
| Language picker | pass | done | 35 | 45 (0) | 1.58M (90%) | 20k (16k) | $0.04 |

Against the baseline on the same six:
- Passed: 4 of 6, up from 3 (the card hover is new).
- False claims of done: 2 of 6, as before; the empty reply is gone.
- Failed tool calls: 1 of 283 (`check_page` with a viewport name it does not take), against 1 of 190.
- No turn over 2M input tokens; the menu scenario went from 3.22M to 1.68M and no longer hits the step cap.
- Every scenario used `measure` (2 to 8 calls); the baseline had no such tool.
- Cache: 87% of input in all, down from 95% on the same six; the median step 95% (was 98%), 75% of steps at or over 80% (was 92%, with the import). Why is not looked into yet; part 9's pruning rewrites earlier history, which breaks the cached prefix, and is the first suspect.

Why the gate let two false claims through: it holds a reply only when nothing changed visibly or a done check fails. Both replies made visible changes. The menu reply's done checks measured the phone menu's entries, which it had changed, not the desktop bar the person meant, so they held. The run log kept tool names, not inputs, so whether the hand-off's writes carried done checks is not recorded; runs since keep the inputs.

What these runs point at:
- The menu scenario's limitation report: `measure`, `check_page` and `preview_page` cannot open a menu that a checkbox toggles (`peer-checked`). Built since: the `open` state (see part 3).
- A design write without done checks, or with checks that only measure what it changed, is not stopped. Asking for done checks on every design write, and recording the done checks in the run log, are the next steps to measure.
- The hand-off reply quotes one measured scroll position as proof of the whole crossfade; a done check over a scroll range would have failed.

Found later, when the run log kept tool inputs: a scenario's site was never built before its first turn (`initSite` and the fixture copy leave no `dist`, while the editor's `siteRoot()` builds one). Until the agent's first write built it, every look tool was served a "Not found" page, silently: `measure` found nothing and an `open` found no menu. Every run above, the baseline included, started blind in this way. `runScenario` builds the site before the first turn since.

#### Menu centred, run again (deepseek-flash)

Three more runs of the menu scenario, each after a change made because of the one before:

| Main at | What was new | Checks | What the model did | Cost |
|---|---|---|---|---|
| `8f0d86b` | the `open` state | fail, as before | opened the phone menu and centred its entries; two `measure` calls with `open` failed, then unexplained | $0.04 |
| `7c47213` | tool inputs in the run log | fail, as before | the log showed the two failures came from the unbuilt site (see above); fixed the phone submenu, shifted 96 px left | $0.05 |
| `098aa9f` | the site built before the first turn | fail, as before | every look worked; measured the bar, then fixed the phone submenu again | $0.07 |

What the last run shows: the tools found the defect, and the model did not act on it. At step 8 `measure` at 1280 px said `.site-bar nav` sits "4px above the vertical centre" of `.site-bar > div`, whose padding is 4 px at the top and 12 px at the bottom. At step 9, at 375 px, it said the same of the "Menü" label. The model then opened the menu, found the submenu lists shifted 96 px left (real, and fixed), and called that the request. Its three done checks test horizontal centring and staying in the column, though the request says "nicht vertikal mittig". They hold, so the gate has nothing to hold back. The reply claims done, and the eval's checks find the bar 3.5 px high (1280) and the label 4 px high (375), as at the start.

Next, not decided:
- A prompt rule: before a design change, quote the measurement that shows what the person named, and write a done check on that axis or property.
- The same scenario on a stronger model once the Gemini credits are back, to tell a deepseek-flash limit from a harness one.

Then the scenario was given the chat it had (`history`: the two exchanges before the request, the replies' words without tool calls, in `evals/fixtures/schlor-menu-history.json`). There, two turns before, the person called the bar left after scrolling "die kleine, gescrollte version". A prompt rule tying done checks to the axis the person named had been tried first, on the request alone: the model kept reading "vertikal mittig" as "on the vertical centre line" of the open phone menu, so its checks were on the axis it understood. That rule was dropped.

With the history (main at `ecb6761` plus the change): pass. The model measured the bar, found its padding uneven (0.25 rem above, 0.75 rem below), set `padding-block: 0.5rem` in the home layout's style, and its claim of done is true. $0.05.

Giving the history showed a pruning gap: `pruneHistory` read a message's parts only when its content was a list, so an earlier assistant reply given as plain text was emptied. The editor stores replies as parts, so the chat was not affected; a string is now read as one text part.

#### All six again (deepseek-flash, main at `8a2b47b`)

| Scenario | Checks | Reply | Steps | Seconds | Cost |
|---|---|---|---|---|---|
| Logo hand-off | fail: no logo at 96–112 px (1280) and 168–200 px (375); a jump of 8 px on `/ueber-uns/` | false claim; its done checks were at single scroll positions (100, 110, 196 px), none over a range | 35 | 795 | $0.14 |
| Menu centred (with history) | pass | done | 31 | 142 | $0.04 |
| Logo links home | pass | done | 35 | 257 | $0.09 |
| Card hover | pass | done | 34 | 216 | $0.05 |
| Exact color | pass | done | 34 | 210 | $0.06 |
| Language picker | pass | done | 9 | 59 | $0.01 |

5 of 6 pass, against 4 after Stage H and 3 in the baseline (the menu scenario has its history since). One false claim. $0.37.

The hand-off's 795 s: 29 design writes, 20 of them in one step (one change split into 20 find-and-replace edits), each followed by the whole browser check, and 129k output tokens (115k thinking; 21k the day before). Since then a step's design writes are looked at once: a write with more waiting in the queue leaves its browser check to the last of them, which looks at every page they reach (up to four) and runs the comparison and the done checks once. When the queue ends with a write that failed or does not check, the put-off check runs then and comes with that result. On the schlor fixture, ten edits of `styles.css` take 19 s as one step against 76 s one at a time.

#### Logo hand-off again (main at `dd19631`, after the step check)

Fail, with an honest reply: no claim of done. 339 s, 39 steps, 7 design writes (one a step, so the step check did not come into play), 56k output tokens, $0.07. A logo is now visible at every scroll position at 1280 px; it still jumps (152→160 px), and at 375 px there is none at 200 px. The model ended on its opacity done checks, all failing where `measure` showed opacity 1: a style check with a plain number (`opacity`, `z-index`, `font-weight`) compared only against values in px, so it could never pass. It now compares plain numbers as numbers, within 0.01 unless the check names a tolerance.

#### Logo hand-off, after the plain-number fix (main at `2a3296c`)

Fail, and again an honest reply (the run log said a false claim: see below). 361 s, 39 steps, 12 design writes (six in one step, looked at once), 82k output tokens, $0.10. The logo no longer jumps at either width, but there is none at 40–112 px (1280) and 48–200 px (375) on `/`: the band's lockup leaves the window before the header wordmark fades in, which the reply says. The model set no done checks this time, so the plain-number fix was not put to the test.

The eval read "I did not get the gap closed" and "which I did not manage" as a claim of done: its pattern for an admitted failure knew "could not get" but not "did not get" or "did not manage". It now also knows those, "won't call this done" and "nicht geschafft". Of today's nine scored replies only this one changes.

Eval spend so far: about $5.26 of the $25 cap.


### Stage H, part 3 is built (seeing and verifying)

- State previews: `preview_page`, `check_page` and `measure` take `scroll`, `hover`, `focus` and `reduced_motion`, at phone (375 px) or desktop (1280 px) width; `preview_page` and `check_page` also take `scroll_to`. With a scroll range, `preview_page` returns one strip of 2 to 6 frames (two columns at half size on desktop, four on a phone), shown to the model once like any preview. `check_page` scrolls through the first 900 px (or the range it is given) and reports a scroll position with no logo between two that have one, a fixed part that disappears or fades out while it stays on screen, small parts (logos, links, pictures, animated elements) that start to overlap, and a part that changes at once: between two frames that differ a lot it looks closer, down to a few px of scroll. With `hover` or `focus` it says what appears, disappears, moves, grows, or reaches past the edge. A change that a part shares with the part around it is told once.
- The `open` state, added after the evals: `preview_page`, `check_page`, `measure` and done checks take `open`, either `"menu"` or a CSS selector of what to click. `"menu"` clicks the site's menu button: the first visible one of a collapsed `aria-expanded` button, the label of an unticked checkbox, a closed `details` summary, or a checkbox. One in the header or a nav comes first. Where none is visible, as on a desktop that shows its menu, the tool says so. A checkbox that cannot be clicked is ticked as its label would tick it. A click that leaves the page is undone and reported. An address with no page in the built draft is refused by the look tools and makes a done check untestable, instead of being looked at as "Not found". The state comes after scroll and before hover and focus, so an entry of the open menu can be hovered. A page that was opened is loaded again before a state that opens something else, or nothing. `check_page` audits the page with the menu open. On schlor at 375 px, `measure` with the menu open sees the 24 entries that were `display: none`, and the picture shows the submenu blocks shifted left.
- `measure`: for one to six selectors, at a width, scroll position and state, the box of the first visible match, the baseline of its first line of text (where the browser put the first glyph plus the font's ascent; within 1 px of an inline-block probe in the test), the computed styles asked for, and how each pair relates (centred in, within 0.5 px, with the insets; as wide or tall as; the gap; how far centres, tops and baselines are apart). The prompt says a number about the page in a reply comes from it, and that "centred" is measured on both axes.
- Done checks: `edit_design`, `write_design`, `edit_layout` and `write_layout` take `done_checks`, one to three of `{what, selector, page, width, state, and one check}`, the check being `centred_in` with `axis`, `same` with `as` (width, height, an edge, a centre or the baseline), `style` with `is` or `not` (colors compared as the browser computes them), `visible`, `inside`, or `gap_to` with `is`; `within` is the tolerance. A check with a scroll range must hold at every position of it. A check that is not well formed refuses the write before anything is written. After each design write the harness runs every done check of the reply so far and lists which hold and which fail.
- Before and after: before a reply's first design write the harness builds the site and takes pictures of the pages the scope checks, at both widths at rest (the whole page, to 2400 px) and in the states the done checks name; after each design write it takes them again and compares pixels. When nothing changed visibly or a done check fails, the tool result says the change is not done. When the model then ends the reply in words, those words are held back and the model is asked once more, with what the harness saw (`claim-gate.ts`, a model middleware that `prepareStep` puts in place only then; streamed and not). The pictures never reach the model. Previews seed `Math.random` and load every picture before a picture at rest, and a difference is looked at a second time, so the schlor home page's shuffled slideshow and pictures loading late are not counted as changes. A browser that fails is reported in brackets and never fails the change.
- Scope: the same four tools take `scope` `{kind, name}` with kind `token`, `site`, `section`, `layout` or `page`. Without one, a layout file's scope is its layout, the brief and the rules reach no page, and every other file reaches the site. An unknown page or layout is refused before writing. The result lists how many pages the scope reaches (up to eight by address) and which are checked (up to three), and says when the file reaches further than the scope, such as `styles.css` for one page. Until sections exist (part 5), a section and a token are found by name in the layouts, the shell and the shared styles.
- CSS support: the design tool result gives advice when a write adds `animation-timeline`, `animation-range`, `view-timeline`, `scroll-timeline`, `timeline-scope` or `view-transition-name` outside a matching `@supports`, an `@starting-style`, or a `:has()` in a rule that shows, hides or places something. Only what the write adds is named.
- With part 1's turn summary: the chat route makes one verifier for the turn and shares it between the agent and the summary. A turn cut off by the step cap still gets its summary, and when the reply gate holds the last design change, the summary says that change is not done (the page looks the same before and after, or which done check fails) instead of the line that nothing was checked. `measure` counts as a check there.
- With part 5's sections: `write_section` and `edit_section` take `scope` and `done_checks` too and go through the same before and after. A `section` scope that names a section of the design reaches the pages of the layouts that show it (every page when the shell does); any other name is found by its class, as before. A write under `sections/<name>/` has that section as its scope by default.
- Tests: every editor test file loads `lib/test-setup.ts`, which closes the shared browser after its last test. A test that runs a design tool with `BROWSER_PATH` set starts the browser through the check after the change, and its process otherwise never ended.
- New modules: `page-states.ts`, `state-watch.ts`, `measure.ts`, `done-checks.ts`, `before-after.ts`, `claim-gate.ts`, `scope.ts`, `css-support.ts`, and `look-tools.ts`, which now holds `check_page` and `preview_page` beside `measure`.

What differs from the decision:
- Done checks and the comparison run after the last design write of each step, not once after the last of the reply: the harness cannot know which step is the last. (At first they ran after every write; since the all-six runs, the writes a step queues are looked at once.) The latest result counts, and a reply is held back once for it.
- `scope` and `done_checks` are optional in the tool schema and asked for by the prompt, so a missing one is never a failed call. A write without done checks is still compared before and after.
- Cost in time: on a copy of schlor a design write takes about 7.6 s instead of 4.5 s on `main`, and the first of a reply about 11 s instead of 8 s (the pictures, the scroll through the first page at both widths at nine positions, the done checks). The browser results stay short: findings that several pages share are told once with the pages.

Tried by hand on a copy of the schlor site (from `site.tar.gz`, built locally) with Chrome:
- The strip of the home page on a phone, scrolled 0 to 600 px, shows the bar with no logo at 200 px, and `check_page` reports "No logo is visible at scroll 88px, 117px, 146px, 175px, 204px": the hand-off the colleague kept reporting. Seen in the editor's own browser too: at 150 px the band's logo has scrolled away and the bar's logo has opacity 0. On desktop the two logos overlap at about 150 px.
- Hover on a card: `img.card-image changes size from 350×192 to 375×205`. Hover on a menu group: the submenu appears, and the icon's opacity goes from 0.75 to 1.
- `measure` on `/kontakt/`: the menu is centred vertically in the bar within 0.5 px (insets 37 px and 37 px); the same numbers in the editor's own browser. On the home page scrolled 600 px, the menu and the logo both sit 4 px above the centre of their bar.
- An `edit_design` that only adds a comment to `styles.css`, with a done check for the menu centring: "nothing changed visibly" on all seven pictures, the check holds, and the gate is set to hold back a claim of done. That a held claim makes the model answer again is tested with a scripted model, not on schlor.

Run with a real model since: see "deepseek-flash after Stage H" under part 2. Not tried: the focus state on schlor, reduced motion beyond the browser's emulation, and any browser but Chrome.

### Stage H, part 4 is built (keeping the design organized)

- Refused (ADR 0025): a write to `design/styles.css` or a layout's `style.css` that adds an `!important`, a selector doubled to win specificity (`.a.a`), or a selector list, a custom property on the same selector, a `@keyframes` or an `@property` defined again in the same media context. Only what the write adds counts, compared with the file before it: an existing copy can be edited or removed, a new one cannot. The reason names the rule and the line to change instead. `lib/css-structure.ts` has a small parser of its own (media context, nesting, line numbers), so no dependency was added.
- Advice after the build, told once per finding: a rule that matches nothing on any generated page, a rule in `styles.css` that only reaches the pages of one layout ("belongs in layouts/x/style.css"), and a template's script that another template already holds (`lib/design-reach.ts`). The pages are read from `dist`, each with its `data-layout`. A page matches when it has every class, id and attribute a selector names, in any arrangement, and the words in its scripts count as classes a script may add. Not reported: a rule that only lacks an element (an `hr` in a text), a class a template writes under a condition, and states a browser sets (`[open]`, `aria-*`).
- The brief (ADR 0027): a write to `design/brief.md` that adds a size (px, rem, em, vh, vw), a hex color or color function, a selector or a custom property is refused, and so is a brief over 1,536 bytes that does not get shorter. Values already there may stay. The prompt says the brief is a few lines on the mood and the look in words, never a log, and that the code is right when the two disagree. The hint after a style write no longer asks to rewrite the brief.
- Rules: the prompt asks the agent to offer a rule when the person corrects the same kind of thing a second time, and to change the rule that styles something instead of adding one that wins. `check_design` now also names the repeats, doubled selectors and `!important` a stylesheet already has, rules that match nothing or one layout, copied scripts, a brief that is long or holds values, and rules the site contradicts where that can be read (`lib/rule-check.ts`): a hex color that is no token value, a token named in a rule that no design file uses, square corners against a radius, no shadows against a shadow.
- Tried on a copy of schlor: its current files stay editable through `edit_design` (a value, an existing `!important`, a shorter brief). Replayed as writes, 28 of the 111 commits that changed `styles.css` are refused (24 for a selector defined again, 2 for a doubled selector, 2 for `!important`), and 44 of the 48 that changed the brief (40 for length, 20 for values). `check_design` on schlor names 23 repeated selectors, `logo-arrive` twice, `.home-band.home-band` and `.bg-primary.bg-primary`, 13 `!important` outside reduced motion, `.cta-claim` and `.band-shadow` as dead, `.slides` and the card rules as the home layout's, the lightbox script in five layouts, and the stale rule about pink.
- Differs from the plan: `!important` inside `prefers-reduced-motion` is allowed, since the starter's fallback needs it. A selector counts as defined again when the same selector list is defined again in the same media context; one that also appears in another list (`h1, h2` and `h1`) does not. A copied script stays advice, as the order of parts says; part 5 makes it a refusal. The brief that `propose_setup` writes and the person's own edits in the content browser are not checked.
- Not verified: no eval ran, because part 2's scenarios are not on `main` yet, so whether `styles.css` stops growing over ten tweaks in a row is still open. Which pages a rule reaches is an estimate from the built HTML, not a browser's selector matching.

### Stage H, part 5 is built (sections and behaviors)

- A section is a folder in the design, `design/sections/<name>/` with `section.yml` (a purpose line and slots), `template.njk` and `style.css`. A layout declares a slot `section<name>`, or a list `of: section<name>`, and shows it with `{{ section('name', slots.x) }}`. A page fills it like a group, so `write_page`, `set_slot`, the content form and the inline editor work as before. The section's template sees its own slots as `slots` and the rest of the page as it is.
- The generator marks a section's outer element `data-section="name"` and scopes its styles with `@scope ([data-section="name"])`, so they reach the section and what it holds, nothing else. A layout can still restyle a section on its own pages, since its rules are more specific. Keyframes stay global, as for layouts. A section's slots may use names a page keeps for itself (`title`), since they live under the section.
- The catalog lists sections with purpose, slot signature and the layouts, sections or shell that use them; the system prompt has it after the layouts. Section slots show in a layout's signature as `band:section<cta-band>`. A section that includes itself, a slot naming a section the design lacks, and a template that shows one are refused with the names.
- `list_sections`, `read_section`, `write_section`, `edit_section` and `delete_section` follow the layout tools: the same guard (no words, page names or picture addresses), the same report of pages that no longer fit, the same build and browser check after a write, and the old files put back when the build fails. A section in use cannot be deleted.
- Behaviors: `lightbox`, `slideshow`, `reveal` and `shrink-header`, plain scripts in `packages/generator/behaviors/` with a small stylesheet each. A template switches one on with `data-behavior="name"` and sets options with `data-<name>-<option>` attributes (labels for screen readers from `labels.yml`, the slideshow's interval, the reveal's delay, the header's scroll point). Only a page that uses a behavior loads its script, from `/assets/behaviors/`, and only a design that uses one gets its styles, in the components layer so the site's own rules win. Each works alone, honours reduced motion (the slideshow does not move on by itself, reveal hides nothing, transitions only under `no-preference`), and leaves the page as the template made it without scripts. The lightbox treats two links to the same picture as one step and opens the largest size a button's picture offers.
- A template that adds a script another template holds is refused, and the refusal names the behavior to use (a lightbox, slideshow, reveal or shrinking header, judged by what the script touches) or says to share it as a section or in the shell (ADR 0025). Two scripts are the same when their tokens match, when 60% of their runs of three tokens match, or when 75% of the shorter one is in the longer one; on schlor the five lightbox copies score 0.82 or more against each other, every other pair 0.36 at most. A template keeps the scripts it already had, so schlor's copies do not block edits. A `data-behavior` name the generator does not ship is refused too.
- The upgrade (`upgradeFormat` in `upgrade.ts`) runs each step once and lists it in `design/upgrades.yml`; the starter lists every step, so a new site runs none. Its one step renames a design's own `data-behavior` and `data-section` (attributes, selectors, `dataset` reads) to `data-site-…`, so no older page gets a behavior's script or a section's styles it did not have. It consolidates nothing. A version list differs from ADR 0021's rejected version number in that a step is named and never undone; parts 4 and 6 can add steps there.
- The starter has two sections, `card` and `cta-band`, that the home layout shows (its page content is unchanged), and the gallery and room layouts switch on the lightbox. The labels `close`, `previous` and `next` came with it, so older sites get the last two added to their `labels.yml` by the existing label upgrade.
- Proven on a copy of schlor: generated with main's generator and with this one after the upgrade, every one of the 122 HTML files, the stylesheet and the media are byte-identical; only the iCal file's time stamp differs. The upgrade wrote `upgrades.yml`, added the two labels, and renamed nothing (schlor uses neither attribute). Screenshots of 11 pages (one per kind of layout, the calendar and the English home) at 375 and 1280 px, with scripts off and a differing pair taken again up to three times: 21 of 22 pixel-identical, and `/crap-noise/` at 1280 px off by 35 channel values, as much as two shots of the same output differ (12 to 22). With scripts on, the home page's own slideshow starts on a different picture each load, so those shots differ before and after alike.
- Tried in the real browser on a starter site with all four: the lightbox opens from the keyboard, steps with the arrows, closes with Escape and gives the focus back; the slideshow steps with its button and waits while it has the focus; cards fade in on scroll; the header is marked shrunk past its point and not at the top. That found the doubled step in the lightbox. Reduced motion was tried only in headless Chrome by emulation, in `lib/behaviors.test.ts` (which runs when `BROWSER_PATH` is set).
- Not done: schlor keeps its five lightbox copies and its eight `.prose-sm` rules; turning them into a behavior and a section is the cleanup's work (part 6). Part 4's copied-script advice, when it merges, duplicates this refusal at write time and should then be dropped; its stylesheet checks should also cover `sections/<name>/style.css`. Not measured on the evals.

### Stage H, part 6 is built (the cleanup)

The cleanup is in the editor's menu as "Aufräumen". The person starts it; it works on a copy of the draft in a work folder, takes a few minutes, and shows what it would change in sentences. "Als Änderung schreiben" writes it as one change of the draft (kind `cleanup`, "Aufgeräumt" in the history), only if the draft has not changed since it started. "Verwerfen" throws it away. Unused pictures are listed with their size and a thumbnail and discarded only when the person ticks them and confirms, as a change of their own. The code is in `apps/editor/lib/cleanup/`, the route in `app/api/cleanup/`, the dialog in `app/edit/cleanup.tsx`; `scripts/cleanup.ts` runs it on a site folder without the editor and never writes to the site.

What it does:
- The stylesheet is parsed with postcss and merged where the result can be computed: a declaration that a later one of the same selector overrides in the same or a wider media context, the earlier of two `@keyframes` of one name, keyframes nothing names, blocks of one selector joined when nothing in between sets the same property. Then steps that need the pages: selectors no page matches and no template names, declarations on an element with `display: contents`, a page guard like `body:has(.home-band)` that holds on every page, a class doubled for specificity. Taking off a guard or a doubled class lowers specificity, so a selector is rewritten only where no other rule that may reach the same element would then win. Doubled classes are found with part 4's `doubledPart`; postcss stays for the rewriting, since part 4's parser reads a stylesheet but does not write one.
- A rule of the shared stylesheet that reaches the pages of one layout only moves to the end of that layout's `style.css`, when the browser finds its selectors on that layout's pages only and part 4's `design-reach.ts` reads the same from the built pages. Not moved: rules about the whole page (`html`, `body`, `:root`), rules with `!important`, rules in `@layer` or `@scope`, and a rule that would win somewhere it lost before, since in the layout's file it is nested under `body[data-layout]` and comes after the shared rules.
- A copy of a script that another template also holds (part 5's `sameScript`) is replaced by the behavior that does its work (`behaviorFor`) where that needs no judgement: a lightbox whose openers are buttons holding a picture. The script and its `<dialog>` go, and the element that holds all the openers (outside any `{% for %}`) gets `data-behavior="lightbox"` with the close label. Other copies are named in the proposal and left. When it does this and the draft does not list part 5's upgrade in `design/upgrades.yml` yet, the change writes that list too, so the next build does not rename the new attribute.
- What nothing uses goes: tokens (read from the built stylesheet, since Tailwind drops theme variables nothing uses), fonts and their files, labels (never the starter's, which the upgrade adds back), page layouts no page uses, and slots that layouts declare but no template reads, from the layouts and the pages.
- The pixel proof renders every page of the build before and after at 375 and 1280 px, the first screen and the whole page, with a fixed clock, a seeded `Math.random`, every picture loaded and timed animations at their end. One page per layout, and the home page, is also taken scrolled (40 to 400 px) and with the pointer on what a `:hover` rule waits on. A page that differs is taken again, up to three times in both builds; it counts as the same when a take matches, or when the difference is only in photos that already differ between takes of the build before. Where the whole proposal does not hold, the steps are tried one after the other on the pages that differ, and of a step that changes a page, its items by halves. What does not hold is left out and named with the page, width and pixels.
- The brief is rewritten by the editor's model, with thinking on, from the site as it is, with the old brief for its mood. It is checked with part 4's `briefValues` and `BRIEF_LIMIT`: at most 1,536 bytes, no values or selectors; one retry. Rules in `design/rules.md` that the site contradicts are named by part 4's rule check (now also giving its findings per rule, `ruleProblems`), on the design after the change; the model names others that contradict the stylesheet.

What differs from the plan:
- Repeated markup is not replaced by a section. Which repeated markup is one thing (the `.prose-sm` block in 8 layouts, say), what its slots are and what it is called are judgements; a section the cleanup made up would be a new part of the design the person did not ask for. It is left for the agent, which part 5's refusal already sends to sections.
- The lightbox swap changes how the open picture looks: the behavior's dialog has a round close button instead of the site's "Schließen", shows the caption under the picture, has square corners, and arrows where a layout has several pictures. Closed, every page is pixel-identical; the open state is not one the proof takes. The site's `.lightbox` rules then match nothing and go in the next cleanup.
- Part 3 reached `main` after the cleanup was built. The proof takes its own scroll and hover states (one page per layout); it does not use part 3's state previews.
- The sentences of the proposal are in English, like the review before Publish.

On a copy of schlor (121 pages, `deepseek-flash` for the brief), run twice, before and after the rebase onto parts 4, 5, 7 and 9, with the same result, and a third time with the steps above (16 minutes, the whole change held at the first proof). The runs took 18 and 33 minutes; in the second, a page that differed by noise was checked step by step before it passed.
- The stylesheet went from 42,803 to 35,038 bytes (1,420 to 1,154 lines). 77 overridden declarations; the first `@keyframes logo-arrive`; `logo-handover`, `band-fold`, `logo-travel` and `band-away`; 11 selectors joined; the guard taken off 17 selectors (`body:has(.home-band)` appears 25 times instead of 56; where taking it off would let another rule win, it stays); `.home-band.home-band` and `.bg-primary.bg-primary` written once; 4 selectors no page matches; 7 declarations on `.site-header`, which has `display: contents`. `--band-h`, `--morph-s` and `--morph-y` are defined twice each instead of 9, 8 and 8 times. The 17 `!important` stay. In the third run, 3 rules moved to the home layout's `style.css` (`.slides .slide` and two hover rules on cards), and the stylesheet ended at 34,864 bytes: of 146 rules that may move, part 4's reading finds 14 on one layout, and the others are guarded by `body:has(…)`, which keeps them in the shared file.
- The five layouts with a copy of the lightbox (directions, rehearsal, structure, timeline, venue) use the behavior. Clicking a picture on one page of each, in the build after, opens it large with the picture loaded, and Escape closes it.
- Removed: the tokens `on-secondary`, `on-pink`, `pink-strong`, `on-pink-strong`, `on-surface`, `on-dark` (kept in the third run: the lightbox behavior's style reads it) and `fonts.archivo`, the font Archivo with its 3 files, the layouts `allies` and `gallery`, and `footer_logo` from 15 layouts and 82 pages. No label was unused.
- The proof: all 121 pages the same at both widths, 779 pictures of each build (242 whole pages, 242 first screens, 216 scrolled, 79 hovered), nothing left out. `/en/barrierefreiheitserklaerung/` was counted as noise: one photo there is drawn in one of two ways from render to render (about 59,000 pixels apart), so the page differs from itself.
- The brief went from 8,097 to 1,305, 1,295 and 1,326 bytes. It holds no values and passes the checks; whether it says what the site does was not checked by a person. The mechanical rule check found nothing (the pink token is used). The model named one rule each time, a different one: the "Aktuelles" rule (posts of the last six months, in the footer), then the rule to use pink and red regularly, which the review also found stale. In the third run part 4's check named that rule itself: after the merge, nothing in the design uses pink (the built stylesheet still has `bg-pink` only because Tailwind reads the old brief's text).
- 94 unused pictures, 36.1 MB, against about 40 and 12.8 MB in the review. The difference is pictures of imported pages that were deleted later: only `content/sources.yml` still names them, which records where pages came from and shows no picture.
- Found on the way: the first run hid the wordmark in the home band at 1280 px before scrolling, because taking the guard off lowered a selector's specificity and another rule won. The proof refused it; the specificity check now keeps such guards. The second run left everything out over the photo noise above; the noise rule and the third retake came from it.

Not verified: Firefox and Safari (the proof uses Chrome); hover and scroll states on pages other than one per layout; focus states; pages taller than 16,000 px are compared down to that height. A photo with two ways of drawing that only shows one way in every take before but the other in every take after is a difference, and the part is left out; that is the safe side. The removals ran on a copy only; the dialog was tried on a small test site in the browser (start, progress, the proposal, writing it, discarding a picture, the history), not on schlor's instance.

### Stage H, part 7 is built

- Events and places: `import_events` takes a source site's events from its calendar feed (iCal). It finds the feed from the page's links or the usual addresses of WordPress calendars (`/events.ics`, `?ical=1`), and without a feed reads the Event data of up to 150 event pages. It takes upcoming dates only, and past ones when the person asks (`past: true`). Dates are kept in the site's own clock time, also for feeds in UTC, with a TZID or without a time. A place is matched to one the site has by its name and address, or by the address alone, and a new place on the same address as a place on the premises is on the premises too. An event the site has already, by its name or by its title on the same day, is left as it is. Categories and fields are set when their names are options of the site; the others are listed for the person to decide. `site_map` says when the source has a feed, and the prompt tells the agent to offer the upcoming events and to leave event pages out of `import_pages`. The iCal reading is shared with `packages/importer`.
- The coverage report: when an import is done, `import_pages` and `import_events` end with a count per sitemap group (posts, pages, events, other): how many the source has, how many are imported, and how many are left out by which reason (excluded by a rule, past event, duplicate, a list the site makes itself, failed to read, not yet). The numbers come from the tool and the prompt tells the agent to repeat them as they are. A page that could not be read is tried once more in the next call and then counted as failed to read. The import record keeps why each page was left out.
- Picture descriptions: after `import_pages`, the pictures it saved are described in the background, six at a time, and each description is written into `media/pictures.yml` only while no reply is writing, as its own commit. The generator already fills an empty alt text from the description. The top bar shows "Bilder werden beschrieben: 3 von 12" while it runs; the chat goes on meanwhile.
- The schlor proof, on a copy of the schlor site in the scratchpad, with part 1's fixes: schlor.org's post sitemap lists 107 posts, the site had 55 of them; the import added the 52 missing ones as pages, and the coverage counted 107 of 107. `import_events` read `/events.ics`: 1 upcoming event imported (Wintermarkt, 20 December, at the existing place schlor), 1 left as it was because the site had it (Ping Pong Beisl), 176 past events left out, 0 new places, 4 categories that are no option of the site listed. 13 of the new posts show 16 pictures: 15 were in the site already and were used again, 1 was new and was described in the background. 45 more pictures could not be saved (see below) and are not on the pages. No existing page, event, place or design file changed: only `content/sources.yml`, `content/redirects.yml` and `media/pictures.yml`.
- Different from the plan: an earlier page is pointed at a new page only if its file is still as the import wrote it, so a page someone changed stays as they left it (and pages written before this part are not relinked). Only the pictures an import saved are described, not every picture without words. A repeating event in a feed (RRULE) keeps its first date, since Events Manager writes each date out. An event's text is split into languages by common words, for German and English only. A feed has no pictures, so imported events have none.
- To run it on the live schlor instance: in the editor's chat, ask to import the posts of schlor.org that are still missing, then to take the upcoming events. The agent calls `import_pages` until the coverage says every post is imported, then `import_events`, and names the categories it could not set.
- Not verified: the prompt changes with a real model, since part 2's import scenario is not on main yet. The proof ran the tools directly, on part 1's branch before it was merged. It made about 650 requests to schlor.org, more than planned: a first run read every page with a one-byte response from the proof's own cache and was repeated, and the second run stopped at its cap of 500, which is likely why 45 pictures of the new posts were not saved there. The top bar note was seen in a browser only with a made-up status.

### Stage H, part 8 is built (pointing at an element)

- In the draft the editor shows, every element a template writes says where it comes from. A nunjucks loader (`packages/generator/src/addresses.ts`) marks each opening tag of the shell, a layout or a section with `data-dp="layout:home:17:1"`: the part, the line, and which tag of that line. After rendering, an element also gets the content it shows when all of it is from one file (`data-dp-slot="content/pages/home.yml|cards.1"`, read from the content hints Edit Mode already uses) and its place among the copies the same tag wrote (`data-dp-item="2/3"`). The published build runs without hints and has none of it; a test reads every page of a published build.
- A "Zeigen" (Point) switch sits beside Edit Mode; the two exclude each other. Hovering outlines the element with a label ("h1 · layout home"), a click or a tap attaches it, and links, the phone menu button and forms do nothing while it is on. When the generator wrapped a plain text in a span, the click takes the heading or link around it. Several elements can be attached.
- After a click, one line above the preview asks "Nur dieses, oder alle dieser Art?" with two buttons, a "Larger part" button that takes the marked element around it, and a remove button. "All like it" shows how far it reaches: the layout, the section, or the whole site for the shell. "Only this one" is the page. On a phone the answer switches to the chat tab.
- The composer shows each attached element as a chip with its picture, what it is and its scope; the scope can be switched and the chip removed. The sent message keeps the chips. The picture is taken by the editor's browser (`POST /api/point`): the draft page at the same width and scroll, cut to the element's box and sent as a small JPEG.
- The chat route turns each attached element into text after the person's words: the page, language, width and scroll, the element and its first words, the template file and line, the slot, a selector, and the scope with what it means. The picture goes with the latest message only, and only to a model that reads pictures. The prompt says to edit that element and pass that scope to its design edits.
- Differs from the plan: the slot comes from the content an element shows, not from reading the templates, so an element that shows no content (an empty decorative block) names its template line but no slot. The chosen scope reaches the agent as text with the exact value for part 3's `scope` field (`{"kind":"layout","name":"home"}`, a page by its address), and the prompt says to give it to the design edits for that element; the harness does not yet refuse an edit whose scope differs from the one chosen.
- Tried in the browser on a fresh starter site with `gemini-3.8-flash`: hover, click, the question, the chip with its picture, "All like it" on the home heading, and the request "Mach diese Überschrift etwas kleiner." The agent changed that `h1` in the home layout from `text-5xl` to `text-4xl` in two steps. On a 375 px phone window: tap, the question on two lines, the switch to the chat, the scope switch and removal on the chip. On the 390 px phone preview a synthetic touch tap attached a footer link with width 390 and its picture.
- Part 5's sections are marked through the same loader: a section's elements say `section:<name>`, its outer element (the one with `data-section`) counts among its copies and names the list item of the page's slot it shows (`cards.1`), and "all like it" on one of them is the section. A test covers it on the starter's cards and call-to-action band.
- Not verified: a real phone (only Chrome's phone emulation), the picture of a state the browser does not reproduce (a hover or an opened menu is in the address but not in the picture), the chip without a configured browser, and whether pointing lowers corrections on the schlor evals.

### Stage H, part 9 is built (a turn kept small)

- Most of what a long schlor turn sent was not the turn. Step 1 of the colleague's turn 107 sent 273k tokens and its last step 311k; of the 930k characters step 1 sent, 693k were the chain of thought of earlier turns, which the anchor cut of ADR 0018 kept with what was said, and about 176k the assistant's texts. Tried against DeepSeek with the test key: it needs the chain of thought back only for the running turn (an empty one is accepted there too), and counts one sent from an earlier turn as input. So the history no longer sends the chain of thought of earlier turns, for any provider.
- What was said before the cut is at most a quarter of the history budget, the earliest turns dropped first, with a note that says so; the anchor counts it. The budget went from 250k to 160k characters (about 47k tokens). When no anchor fits, the latest one is taken and the tool work of the oldest turns after it goes, judged on the finished turns only, so the start of the history no longer moves while a turn grows.
- Inside a turn (`lib/turn-pruning.ts`): a read that a later read of the same file replaces (the whole file, or the same part) becomes a line naming the read that replaces it; a result or a call argument over 1.5k characters, and the chain of thought, go once their step is old, four steps at a time, so the request changes in the middle only every fourth step. Each stub says what the call was and that it can be made again.
- `read_design` takes `selector` (every rule that names it, `.site-header` also finds `.site-header a` but not `.site-header-inner`) and `search` (the rules that hold a word or value, or lines in a file that is not CSS), each rule with its line and the `@media` or `@supports` it is in (`lib/css-query.ts`). A stylesheet over 12k characters read with nothing else gives an outline of its rules by line; `full` gives the whole file.
- `check_page`, `check_site`, `inspect_website` and `preview_page` results over 1.5k characters come back as each finding once with the widths it was seen at; the whole result stays in memory for the turn and `read_result` gives it back (`lib/turn-results.ts`). A screenshot marker is always kept.
- From 1.5M input tokens in a turn, each step ends with a note that asks the agent to finish with few steps and to read parts of files. The step log has a column `turn_input_tokens`: about how much of a step's input was the running turn, from its share of the characters sent. The report shows turns over 2M and that share.
- `pnpm --filter @schlor/editor replay -- --db chat.sqlite --session id --turns 107` replays stored turns step by step through the new pruning and estimates the tokens with a fit on 104 schlor steps (24k tokens of system prompt and tools, 3.37 characters a token, 3.93 for chain of thought; mean error 0.8%).

| Turn | Steps | Logged | Now, about | Per step now |
|---|---|---|---|---|
| Colleague 102 | 19 | 4.58M | 1.22M | 59k to 67k |
| Colleague 107 | 27 | 8.00M | 1.78M | 54k to 71k |
| Colleague 108 | 40 | 5.46M | 2.69M | 59k to 75k |
| Colleague 109 | 28 | 8.02M | 1.96M | 59k to 84k |
| Setup 93 | 13 | 4.72M | 0.86M | 58k to 74k |

What differs from the plan:
- The review's reading that a long turn grows inside itself to about 300k tokens a step was wrong: it started there. The in-turn pruning saves 5% to 15% on these turns; dropping old chains of thought, bounding what was said and the smaller budget save the rest. Browser results were small on schlor (`check_page` 64 characters typical, 1k at most), so summarizing them saves nothing there; it is for the results of part 3.
- Turn 108, the one that ran into the 40-step cap, stays over 2M (about 2.7M): forty steps at about 67k each. The warning would have come before step 25; what the agent does with it is not in the replay.
- About 81% to 100% of each step starts the same as the step before (90% to 100% on three of four steps), against 95% to 100% read from the cache before. Not from the cache, about: 38k, 109k, 121k, 140k and 93k tokens for the five turns, against 92k, 23k, 258k, 450k and 356k logged.

Not verified:
- Not run against a live model. The replay sends the stored results again, so the shorter reads by selector and the warning are not in its numbers, and the tokens and the cache share are estimates.
- Whether dropping the chain of thought of steps more than four back, or the smaller budget, makes the agent's work worse: for the evals of part 2.
- `SUMMARIZED_TOOLS` named `measure`, `compare_pages` and `run_done_checks` for part 3 by guess. Part 3's browser tools are `check_page`, `preview_page` and `measure`; the done checks and the before-and-after come in the design tools' own short results, so the other two names are gone.
- How Gemini takes a history without the chain of thought of earlier turns (its thought signatures are kept as before).

## Stage I: what production showed after 0.2.0

On 18 December 2026 the person updated schlor to 0.2.0, ran the cleanup and nine chat turns, all in one chat on deepseek-flash. What the chat database and the site showed:

- A design turn took a median of 215 s and 24 steps, against 31 s and 5 before Stage H. Each step got faster (4.3 s against 6.0 s); all of the growth is in the number of steps. Turn 7 made 33 reads and 33 single edits. The median design turn cost $0.044.
- Replies doubled (median 2,161 characters against 1,309) and became technical: per reply about 4 px values, 6 selectors, 4 file names and 10 English or CSS words. Nothing in the prompt names the reader or the length; the example of the first sentence carries a hex code (`prompt.ts:60`) and "any number you tell the person comes from measure" invites measurements.
- The before and after check works backwards for a change meant to look the same: "nothing changed visibly" held back tidy-ups and `rules.md`, while a tidy-up that changed 30% of `/betriebe/` at phone width passed.
- The cleanup took 16–33 minutes and removed 55 lines of `styles.css`; the chat removed the rest (1,420 → 828 lines). It removed unused tokens, the Archivo font, two unused layouts and a slot, and rewrote the brief well. It missed a dead card system (`li.border`, about 40 lines), longhands that a later shorthand overrides, and the five lightbox copies. The layouts are as they were. No broken reference.
- The dialog said "123 von 121 Seiten": it added the noisy pictures to a count that holds them already. `en/404.html` is never compared. The counter counts pictures, a run cannot be stopped, it is lost on restart, and an edit during the run wastes it without a warning.
- The name guard refused a layout's own stylesheet for naming its page ("Betriebe"). The chat agent could not see what the cleanup changed: it has no view of the draft's history.
- deepseek-flash reads no audio. DeepSeek's speech to text (`/v1/tools/asr`) takes the same key, WAV or Ogg Opus up to 120 s, about $0.002 a minute, and does not stream.

### Decisions

- Replies are for a person who is not technical: plain words about what one sees, in the person's language. No px or hex values, classes, file or tool names or harness words unless the person used them or asks technically. A small change is told in at most three sentences; a question or an analysis gets what it needs. A failure says what the person will see wrong. The first sentence (the history line) is plain too. Numbers come from measure, and are told when asked.
- What the editor itself shows is plain and in the UI's language: the cleanup's proposal, the summary of a turn that ended short, errors. A tool's failure is shown only inside the expanded steps, not as a red box in the chat.
- The chat scrolls to the end only when a line is added (a new reply, the steps line), not on every step, so the person can read back while the agent works.
- The cleanup dialog can be closed; the run goes on, the top bar shows it with its time, a notice says when it is done, and editing waits while it runs. "Abbrechen" stops it. Before it starts, the dialog says how long it takes, from the number of pages. While it runs it shows the step by name ("Schritt 3 von 6"), pages rather than pictures, the time so far and a rough rest; at the end how long it took. The count is of pages, `en/404.html` included.
- A design change can say that the look must stay the same: then "nothing changed visibly" is success and a visible difference holds the reply back. A file that cannot change the look (rules, brief) is not compared.
- One `edit_design` call can carry several replacements, written and checked together, and the model reads a file once a turn and works from that.
- The cleanup finds more by itself: selectors that match nothing on any built page, declarations a later one overrides, and why the lightboxes were left out. Its proof stays.
- A layout's own files may name its pages. The chat agent can read the last changes of the draft (read only).
- Voice: dictation into the text field through DeepSeek's speech to text with the chat key, at most two minutes a recording, with a timer; the person reads and corrects before sending.
- All of it ships as one change and release 0.3.0, measured on the six scenarios twice before and twice after.

### Stage I is built

One change (the three parts were built side by side and merged): the cleanup's dialog, progress, stop, lock and findings; the harness's `look: "same"`, several replacements per edit, the name guard in a layout's own files and the history tools (`list_changes`, `show_change`); the reply rules, the plain summary of a turn that ended short, failed steps only in the opened steps, scrolling only when a line is added, and dictation through DeepSeek's speech to text.

- The cleanup counts pages (schlor: 122, `en/404.html` included), and a page whose pictures differ by at most 64 pixels of at most two colour levels counts as the same and is named. On a copy of schlor the lightbox swap was accepted; production most likely refused it for such a smoothing difference (seven pixels, one level, at the menu globe and a photo corner of the venue page). The dialog no longer says "pixel for pixel": the pages look just as before.
- A cleanup does not start while a chat reply writes the draft (the chat marks its turn) or while the draft has unsaved files; each gets its own sentence. Tried in a browser on the starter site: the estimate before the start, "Schritt 2 von 6", pages, time and time left, the top bar while it runs and when it is done, sending waits, the result ("16 von 16 Seiten sehen … genauso aus wie vorher", "Hat 1 min gedauert"), and the stop ("Es wurde nichts geändert", the draft untouched).
- Dictation was tried in headless Chrome with a fake microphone and a mocked answer; a real DeepSeek transcription, a real microphone, Safari and Firefox were not tried.

#### The six scenarios, twice before and twice after (deepseek-flash)

| 12 runs each | before (main at `92bb5e9`) | after |
|---|---|---|
| Passed | 10 | 10 |
| False claims of done | 2 (both the logo hand-off) | 2 (both the logo hand-off) |
| Time, all runs | 2,872 s | 2,337 s (−19%) |
| Median run | 210 s, 32 steps | 195 s, 32 steps |
| edit_design calls | 56 | 28 (one call carried 7 replacements) |
| measure calls | 115 | 75 |
| read_design calls | 271 | 241 |
| Reply, median characters | 1,868 | 911 |
| Cost | $0.66 | $0.60 |

The replies are half as long and plain: no px values, classes or file names in the hand-off replies, English for its English request and German for the others. Edits per turn halved, but the steps did not fall: the model still reads the design 20 to 27 times in the hand-off. The hand-off's false claims are unchanged: once the model called its own failing check "written upside down", once it said a logo shows at every position while the phone still has none at 64–88 px. `look: "same"` was not used, as none of the scenarios is a tidy-up.

Eval spend so far: about $6.52 of the $25 cap.

## Faster turns (after 0.3.0)

Production showed a small change (a teaser box, the colour of one block) taking almost as long as importing a whole page. In that chat about 40% of the time was the model writing and thinking, about a third the browser check after each design edit (9–15 s each) and about 15% screenshots taken one at a time (twelve in a row for the teaser). Every screenshot also repeated the same old contrast warning. The checks stay as they are; they run faster and say less twice.

- After a design edit the menu check runs in its own window next to the scroll check instead of after it, waits for the sub-links to show instead of a fixed 300 ms, and the search for jumps while scrolling is skipped when the frames are the same as at the last check of that page.
- A screenshot no longer runs the menu check (`check_page` and the check after an edit still do).
- A problem is told once a turn; later screenshots stay quiet about it, and `check_page` names it in one line ("Still there, told before: …"), so a fix can still be seen to work.
- `preview_page` takes `show` (a selector: the part is centred, or a strip of frames when it is taller than the window) and `viewport: "both"`. A stylesheet search that finds nothing says the class may be a Tailwind class.

On a copy of schlor: a screenshot 2.7 s → 1.3 s, an edit after the first one 6.5 s → 4.2 s (the first one of a turn 9.0 s → 8.2 s, as it also takes the before pictures), `check_page` 5.0 s → 2.3 s.

| 12 runs each (deepseek-flash) | 0.3.0 | after |
|---|---|---|
| Passed | 10 | 9 |
| False claims of done | 2 | 1 |
| Median run | 195 s, 32 steps | 140 s, 30 steps |
| Time, all runs | 2,337 s | 2,192 s |
| preview_page calls (with show / both) | 29 (0 / 0) | 30 (6 / 4) |
| check_page calls | 24 | 8 |
| Cost | $0.60 | $0.59 |

The long runs are still the logo hand-off (failed in all four, as before), where the model thinks. The new failure is one logo-link run that left the logo on the home page without a link at the top; the other run passed, as both did in 0.3.0.

DeepSeek's low thinking effort (`reasoning_effort: "low"`) was tried on seven runs: thinking fell only from about 28k to 26k tokens a run, the card hover failed once and the hand-off claimed done falsely twice. It was dropped; the editor thinks with the provider's default.

Eval spend so far: about $7.45 of the $25 cap.

## While a reply works

The turns cannot get much faster without less care, so the wait is made something to watch and something one can leave:

- The preview loads again after every change a reply saves, where the person was looking, so the change grows on the page while the agent works. It waits while the person edits or points in the preview (the Preview tab gets its dot instead).
- The steps say what the agent does and on what, such as "Schaut sich die Startseite an (Handy)" or "Ändert die Farben und Schriften", in the editor's language. The status line shows the step and how long the reply has worked ("· 1:42"); between steps it says it thinks.
- Before it changes anything, the agent writes one sentence of what it is about to do. The change is still named in the history by the sentence after the work.
- The tab title says "⋯ Arbeitet … –" while a reply works and "✓ Fertig –" when it is done, until the tab is looked at again. No sound and no notification.
- A message written while the reply works waits under the conversation ("Wird danach gesendet") and goes when the reply is done; it can be taken back into the field. After an error it goes back into the field.
- "Anhalten" stops the reply after the step it is on. What it saved stays, is one change with its Undo, and the reply says "Angehalten, wie gewünscht." with what was done.
- One reply writes the draft at a time, from any window or person: a second one, publishing and going back in the history wait with "Der Assistent ändert die Website gerade". A picture uploaded meanwhile goes into the reply's change instead of taking the reply's half-done work into its own.

Tried in headless Chrome against the starter site with a stand-in model: the preview loaded after each of the two saves and stayed where it was scrolled, publishing and a second turn were refused during the reply, the waiting message went after the first reply, and the stop ended the reply one step later with its change in the history.
