# Live-App Demo & Inspector Tool Reference (`crbn_demo` tool / `.tools/bin/crbn-demo`)

Prefer calling the structured `crbn_demo` tool directly with JSON parameters.

CLI Usage:
  .tools/bin/crbn-demo inspect --route /
  .tools/bin/crbn-demo screenshot --route / [--aspect 16:9|9:16] --out company/artifacts/growth/shot.png
  .tools/bin/crbn-demo record --route / --aspect 16:9 [--hook "..."] [--cta "..."] [--steps '[...]'] [--captions '[...]'] [--voiceover company/artifacts/growth/vo.mp3] --out company/artifacts/growth/demo-16x9.mp4
  .tools/bin/crbn-demo check-preview
