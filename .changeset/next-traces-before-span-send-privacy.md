---
'@posthog/next': patch
---

Include `traces.beforeSpanSend` in `@posthog/next`'s privacy-aware server client cache so callers configuring span redaction/filtering hooks fail closed instead of reusing an unscrubbed cached client, and derived clients requesting `traces` inherit baseline `traces.beforeSpanSend` hooks.
