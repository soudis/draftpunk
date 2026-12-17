# Sections and behaviors are shared, not copied

On schlor the same lightbox script sits in five templates, `.prose-sm` is defined in eight layout stylesheets, and the request to give every page the home page's cards and call to action could not be met without copying markup into each layout. So the design gets two kinds of shared part. A section is a part of a page with its own slots and styles (a card, a call to action band, a hero) that several layouts include. A behavior is a tested script the generator ships (a lightbox, a slideshow, a reveal on scroll, a header that shrinks on scroll) that a layout or the shell switches on with options. Free scripts stay allowed, because a site may need something no behavior offers, but a script that another template already holds is refused (ADR 0025), so the second use turns it into a shared part.

Rejected: Puck's split into an assembly mode that may only fill existing parts and a design mode that may create them. The person who uses draftpunk most is the one who asks for new looks, and the guard already keeps content and design apart; what went wrong was copying, not creating.

Decided in December 2026 from the schlor review; not built yet. This builds the sections that Phase 2 of the harness plan left out.
