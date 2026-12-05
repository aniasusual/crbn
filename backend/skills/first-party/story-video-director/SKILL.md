---
name: story-video-director
description: CRBN studio reference for multi-scene 16:9 and 9:16 product demo videos, social reels, and hybrid AI + live-UI cuts using crbn_demo and crbn_media.
---

# Story Video Director (CRBN Studio Contract)

## 1. Cinema vs. Product Truth Boundary
- Read `.agents/product-marketing.md`, `.agents/brand.md` (if present), and `company/PRODUCT_TRUTH.json` (`brand_tokens`, `verified_routes`, `verified_features`).
- Use `ai_clip` and `bg_image` strictly for text-free human moments, physical environments, and lighting. Use `crbn_demo` and HTML cards for **100% of product UI, screens, logos, and typography** — never ask diffusion/video models to draw interfaces or words.
- Omit `hook`/`cta`/`captions` on raw `crbn_demo(op: "record")` clips when feeding `crbn_media(op: "compose")` so captions never double-stack.
- Pace `tts` voiceover (`Kore`, `Puck`, `Charon`, `Fenrir`, `Aoede`) at `~2.2 words/sec`, and inspect `*-keyframe-*.png` via `read()` before publishing.

## 2. Structured Tool Calls (`crbn_demo` & `crbn_media`)
- Inspect live route DOM + Retina screenshot: `crbn_demo({ op: "inspect", route: "/" })`
- Record live UI walkthrough: `crbn_demo({ op: "record", route: "/", aspect: "16:9", steps: [...], out: "company/artifacts/growth/demo-16x9.mp4" })`
- Render branded cards / `4:5` PNG+PDF carousels / multi-scene videos: `crbn_media({ op: "card" | "carousel" | "tts" | "music" | "bg_image" | "ai_clip" | "compose", spec: {...}, out: "company/artifacts/growth/..." })`
