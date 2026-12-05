> **CRBN Workspace Path Note (Read First):** All bundled snippets (`assets/snippets/*.js`), GTM detection recipes (`assets/gtm-recipes/**`), and `scripts/{build_recipe.py,check_recipes.py}` are materialized in the workspace at `company/.tools/conversion-tracking/` (as well as inside this skill directory for `read()`). When running `build_recipe.py` via `bash`, run:
> `python3 company/.tools/conversion-tracking/scripts/build_recipe.py --tool <tool> --send <platform> ...`
> and save generated GTM container JSON exports under `company/artifacts/growth/`.

