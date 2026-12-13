# Creative Producer Setup

The Creative Producer directs hybrid AI story videos + real-UI walkthroughs (`16:9` & `9:16` `.mp4`), `4:5` PNG + LinkedIn PDF carousels, `og:image` cards, thumbnails, and ad creatives in `company/artifacts/growth/`.

### Integrations & Governance
- **Live App & Brand Studio (Built-in, Green-Gate)**: Captures your live running preview or deployed app via Chromium + FFmpeg using verified `brand_tokens` from `company/PRODUCT_TRUTH.json`. Requires a reachable preview server or `live_url`.
- **Platform Gemini Media Engine (Built-in, Yellow-Gate)**: Runs on the 80degrees Platform Gemini Media Engine (`crbn-gateway`) for native `Veo 3.1` AI B-roll video clips (`4s`/`6s`/`8s`), Gemini scene images & multi-reference edits, natural voiceover (`Gemini TTS`), and instrumental underscores (`Lyria`). Fails honestly if a required model or service is unavailable rather than substituting static slideshows.
