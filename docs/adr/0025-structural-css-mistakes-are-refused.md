# Structural CSS mistakes are refused, while tokens still only advise

ADR 0014 made every design finding advice, so the agent stays free in how it builds a page. On schlor that freedom grew `styles.css` from 2.5 KB to 42.8 KB over 111 commits: `--band-h` defined nine times, one selector defined ten times, two definitions of the same keyframes, doubled selectors such as `.home-band.home-band` to win specificity, and 17 `!important`. Each patch was added after the last instead of changing it. So a write is now refused, with the reason, when it adds an `!important`, a selector doubled to win specificity, or a selector, custom property or `@keyframes` that is already defined in the same media context; the agent changes the existing definition instead. A copy of a script that another template already holds is refused the same way (ADR 0029). Rules that match nothing on any generated page, raw values, and a rule in the shared stylesheet that only reaches one layout's pages stay advice, and the cleanup (ADR 0028) acts on them.

This amends ADR 0014: tokens still advise, because refusing raw values led the agent to invent token names elsewhere, and colors on schlor stayed tokens without it. What is refused is what makes a stylesheet grow without bound and cannot be read back.

Decided in December 2026 from the schlor review; not built yet.
