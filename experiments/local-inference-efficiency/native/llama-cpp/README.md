# Isolated Qwen4 native candidate

Imported from Korgis `d57de9d42cebc703cf4598b6f84c87dc6b3bad24` under MIT (see LICENSE). Original branches and evidence remain intact. Historical native symbols and flags are retained; the build receipt names Experiments. No Korgis package or submodule is required. Upstream llama.cpp pin: `1579b02545274244eb159d204218d8dfab37baf0`.

Run the synthetic reader test from here: `python3 scripts/native/run_expert_reader_smoke.py`. Build only with a disposable clean upstream checkout and new absolute destination: `bash scripts/build_qwen4_candidate.sh /path/to/disposable-llama.cpp /absolute/new-output`. This patches and commits in that checkout, never installs a production engine or downloads model weights. Build and synthetic smoke are not real inference evidence. Physical loader/allocator qualification requires a separately reviewed supervisor; not ported in this slice. No automatic server startup or authorization.
