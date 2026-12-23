# TSIR emitter identity inputs

`tsir_emitter_code_digest` hashes these files to produce the `emitterDigest` in
TSIR manifests. They are byte-identical copies from the retired Zig runtime, kept
so existing manifests keep their identities. They are read as text; nothing
compiles them. An edit changes every published emitter digest.
