# The design brief describes the look in a few lines and holds no values

Every chat starts from `design/brief.md`. On schlor it grew from 1.2 KB to 8.1 KB because the agent wrote each change into it, pixel values included, and it now contradicts the code on at least seven points (square corners against a 0.75rem radius, a "yellow" call to action that is red, band heights the CSS no longer uses). A brief that is wrong is worse than none, because the agent trusts it. So the brief is now at most about 1.5 KB of prose on the mood and the look, and a write that puts a pixel or rem value, a hex color or a selector into it is refused. Facts that can be read from the tokens, the layouts and the styles are read from there. A lasting preference is a rule, and when the person corrects the same kind of thing twice the agent offers to keep it as one. The cleanup rewrites the brief from the current site and names rules that contradict the tokens or the styles.

Rejected: regenerating the brief from the code after every change, which costs a model call each time and would turn the brief into a second copy of the stylesheet; and dropping it, which loses the one place that says what the site should feel like.

Decided in December 2026 from the schlor review. Built in Stage H, part 4; the cleanup that rewrites the brief is part 6.
