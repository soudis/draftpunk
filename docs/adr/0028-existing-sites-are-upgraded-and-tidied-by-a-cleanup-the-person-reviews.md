# Existing sites are upgraded, and tidied only by a cleanup the person reviews

The harness plan assumed no site was in production, so formats could change without a way across. Schlor now has real editors and about 250 changes of work, so that assumption is dropped: stored chats may still be discarded, but a site's content and design are carried over. A change of format (sections, behaviors, the limit on the brief, where layout styles live) ships with a deterministic upgrade in the generator that runs once per site and changes no page's look. Taste and consolidation (merging a stylesheet built from patches, five copies of a script into one behavior, a slot nobody reads into a site asset) cannot be done by a fixed upgrade, so they go through the cleanup: the person starts it, it proposes one change of the draft, and that change must render every page pixel-identical at phone and desktop width. It removes what nothing uses (classes, keyframes, tokens, fonts, slots), lists unused pictures to discard after asking, and rewrites the brief. It is never run on a schedule, because a change the person did not ask for is one they cannot judge.

Rejected: tidying schlor by hand now. Schlor is the test site for these tools, and a site cleaned by hand would show nothing about them.

Decided in December 2026 from the schlor review; not built yet.
