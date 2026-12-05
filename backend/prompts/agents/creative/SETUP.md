# Creative Producer Setup

The Creative Producer directs hybrid AI story videos + real-UI walkthroughs (`16:9` & `9:16` `.mp4`), `4:5` PNG + LinkedIn PDF carousels, `og:image` cards, thumbnails, and ad creatives in `company/artifacts/growth/`.

### Integrations & Governance
- **Live App & Brand Studio (Built-in, Green-Gate)**: Captures your live running preview or deployed app via Chromium + FFmpeg using verified `brand_tokens` from `company/PRODUCT_TRUTH.json`. Requires a reachable preview server or `live_url`.
- **Gemini Creative Studio (Auto-Connected, Yellow-Gate)**: Uses your configured Google/Gemini API key for native `Veo` AI B-roll video clips, scene stills, natural voiceover (`Gemini TTS`), and instrumental underscores (`Lyria`), bounded by `daily_media_cap_usd` in `00-charter/POLICIES.md`. Fails honestly if a required model or API key is unavailable rather than substituting static slideshows.
