# Branded Media & Story Video Studio Reference (`crbn_media` tool / `.tools/bin/crbn-media`)

Prefer calling the structured `crbn_media` tool directly with JSON parameters.

CLI Usage:
  .tools/bin/crbn-media models
  .tools/bin/crbn-media ai-clip --prompt "<scene>" [--progression "<motion>"] [--image <ref.png>] [--aspect 16:9|9:16] [--duration 5] --out company/artifacts/growth/clips/scene.mp4
  .tools/bin/crbn-media compose --spec '<StoryVideoSpec JSON>' --out company/artifacts/growth/story.mp4
  .tools/bin/crbn-media tts --spec '{"text":"...","voice":"Kore|Puck|Charon|Fenrir|Aoede"}' --out company/artifacts/growth/vo.mp3
  .tools/bin/crbn-media music --prompt "<genre, mood, tempo>" --out company/artifacts/growth/music.mp3
  .tools/bin/crbn-media card --spec '<CardSpec JSON>' --out company/artifacts/growth/card.png
  .tools/bin/crbn-media carousel --spec '<CarouselSpec JSON>' --out company/artifacts/growth/carousel
  .tools/bin/crbn-media bg-image --spec '{"prompt":"..."}' --out company/artifacts/growth/bg.png
