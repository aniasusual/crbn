---
name: run-memory
description: Read prior run records under company/runs/ before repeatable audits, evaluate settled pre/post outcomes, and log compact zero-PII run summaries.
---

# Longitudinal Run Memory

1. **Start of Run**: Check `company/runs/<department>/<job-slug>/` for the newest `<YYYY-MM-DD>.md` record, audit prior recommendations (`done` / `not done` / `open`), and open with a 3-line **Since Last Run** note.
2. **End of Run**: Save `company/runs/<department>/<job-slug>/<YYYY-MM-DD>.md` (`<= 1,000` words, zero personal emails/phones) recording baseline metrics, recommendations with review dates, and open items.
