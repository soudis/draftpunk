# The schlor fixture

The schlor site as it was at the end of its two chats (commit `cc53a2a` of its repository, 24 October 2026): `design/` and `content/` unchanged, and the fonts and every picture the site refers to, made small (the design's and the home page's pictures at most 640 px wide, the others at most 160 px). The Stage H evals (`../../schlor-scenarios.ts`) start from it.

Rebuild it from a checkout of the site with `pnpm --filter @schlor/editor exec tsx scripts/schlor-fixture.ts /path/to/schlor-site`. Nothing in the checkout is run; the site's own scripts run only in the preview Chrome, as in the editor.
