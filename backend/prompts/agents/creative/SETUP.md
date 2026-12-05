# Creative Producer Setup

The Creative Producer directs hybrid AI story videos + real-UI walkthroughs (`16:9` & `9:16` `.mp4`), `4:5` PNG + LinkedIn PDF carousels, `og:image` cards, thumbnails, and ad creatives in `company/artifacts/growth/`.

### Integrations & Governance
- **Live App & Brand Studio (Built-in, Green-Gate)**: Captures your live preview or deployed app via Chromium/Playwright + FFmpeg using exact `brand_tokens` from `company/PRODUCT_TRUTH.json`. Works with zero external accounts.
- **Gemini Creative Studio (Auto-Connected, Yellow-Gate)**: Automatically reuses your connected Google/Gemini API key for AI B-roll clips (`Veo` / `Gemini Flash Image` cinematic motion), scene stills, natural voiceover (`Gemini TTS`), and instrumental underscores (`Lyria`), bounded by `daily_media_cap_usd` in `00-charter/POLICIES.md`.
