# Is Rhubarb Lip Sync good enough for our speech?

Research ticket: nur-zaman/puff-editor#5 (part of the map #1). Researched 2026-12-21.

## Answer

**Yes. Use Rhubarb Lip Sync 1.14.0 with `--recognizer phonetic` for v1**, run once per Speaker track by the local Node server. Keep its output format (Rhubarb JSON `mouthCues`) as the internal lip sync format, so a different generator can be swapped in later without touching the timeline or renderer.

Why that is enough:

- **The avatar sets the quality ceiling, not the recognizer.** The engine draws 4 mouth sprites plus the closed base mouth (5 looks in total), and Rhubarb's 6 basic shapes fold onto those cleanly (table below).
- **Wrong mouths are cheap to fix.** The product already accepts "regenerate, plus Mute-mouth ranges" (`docs/product-decisions.md`, Inputs).
- **Bundling is allowed.** Rhubarb is MIT with permissive dependencies, ships a 64-bit Windows CLI, outputs simple JSON, and handles long files itself: it splits audio at pauses and recognizes the pieces in parallel.

Known weaknesses:

- **The phonetic mode is still English underneath.** It matches any speech against English phones, so non-English sounds get the nearest English phone (source below).
- **Accuracy is modest.** The author says phonetic mode is less precise than the English word recognizer. One third-party benchmark scores it at 0.43 macro-F1 over the 9 shapes on English speech.
- **Higher voices do worse.** The author confirms female and child voices are less accurate (issue #174).
- **The mouth may move during silence.** The same third-party benchmark found mouth movement in 32% of silent frames. That matters if one person's mic picks up the other speaker.
- **Speed on a 30-minute track is not published anywhere.** It has to be measured.

**Fallback if real recordings look bad:** `lipsync-2d`. It is Apache-2.0, a 6.5 MB ONNX model, runs on CPU or in the browser, and writes Rhubarb-compatible JSON, so it drops into the same slot. Its own benchmarks claim it beats Rhubarb. But it is brand new, has a single author and 0 stars, and none of its 7 training languages is South Asian. Allosaurus and wav2vec2 phoneme models are a poorer fit: Allosaurus is GPL-3.0, both need Python/PyTorch, and both output raw phones, so we would have to rebuild Rhubarb's animation rules ourselves.

**Next step (suggested HITL task):** run Rhubarb 1.14.0 on 2–3 minutes of the owner's real code-switched recordings (and a 30-minute file for timing), then judge the result on the actual avatar.

---

## 1. How the phonetic recognizer works, and what that means for mixed-language speech

Rhubarb has two recognizers. `pocketSphinx` (the default) recognizes English words; `phonetic` "won't try to understand entire (English) words … it will recognize individual sounds and syllables. The results are usually less precise … The advantage is that this recognizer is language-independent" ([README.adoc L250–256](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/README.adoc?plain=1#L250-L256)).

In practice, "language-independent" means **English phones forced onto any language**:

- The phonetic decoder loads the same US-English acoustic model and an English *phone* language model (`-hmm …/acoustic-model`, `-allphone …/en-us-phone.lm.bin`) ([PhoneticRecognizer.cpp L19–23](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/recognition/PhoneticRecognizer.cpp#L19-L23)).
- The author's own description of the design: "the underlying language model is still English, but the chances that a given Italian phone is similar to an existing English phone are pretty good." He tuned it on "a short one-minute dialog containing Italian, Spanish, French, and German" ([issue #45, comment 2018-10-08](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/45)). No South Asian language was ever tested.
- The language-model weight is fixed at `-lw 0.8`. Lower values cause "fluttering animation" and higher values "imprecise or freezing animation" ([PhoneticRecognizer.cpp L24–27](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/recognition/PhoneticRecognizer.cpp#L24-L27)).
- **`--dialogFile` has no effect in phonetic mode**: the decoder factory marks `dialog` as `UNUSED` ([PhoneticRecognizer.cpp L13–14](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/recognition/PhoneticRecognizer.cpp#L13-L14)). So supplying a transcript cannot help.
- Mixed-language speech has to use phonetic mode for the whole track. The word recognizer would force English *words* onto the non-English parts, which is exactly what the phonetic mode was built to avoid (issue #45, same comment). Rhubarb has no per-segment recognizer switch.

**Why this is tolerable for us (inference, not measured):** every phone ends up as one of 6 mouth shapes (section 3), and many sound distinctions disappear in that step. Examples:

- Retroflex or dental T/D, and aspirated or unaspirated K/G, all map to the same open-teeth shapes (`T/D → {B,F}`, `K/G → {B,C,E,F,H}`).
- Hindi/Bengali/Urdu-type vowels fall close to English vowels, which map to `B/C/D/E/F`.

The shape that matters most visually is the closed mouth `A` for p/b/m, which is also the weakest (see below).

**Quality evidence:**

- The author measured about 75% accuracy for the English word model ([issue #5, comment 2017-01-12](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/5)). He has published no number for phonetic mode.
- The author confirms poorer results for high-pitched voices: "works best for low-pitched male voices and gets less precise for female or child voices" ([issue #174, 2025-08-24](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/174)). This matters if the friend's voice is higher.
- A third-party benchmark (written by a competing project, so treat it with care) ran Rhubarb v1.14.0 with `-r phonetic --extendedShapes GHX` against hand-annotated English TIMIT (90 speakers) ([lipsync-2d BENCHMARKS.md](https://github.com/Lumonopolis/lipsync-2d/blob/main/BENCHMARKS.md), section 1):

  | Measure | Rhubarb phonetic |
  | --- | --- |
  | 9-shape macro-F1 | 0.432 |
  | Bilabial `A` F1 | 0.323 |
  | Boundary onset error | 44.6 ms |
  | Mouth moving during silence | 32.5% of silent frames |
  | Macro-F1 at +4 semitones, female voices | 0.277 |

  These are scores for exact shape matches on English speech. They say nothing direct about how watchable the result is.
- Rhubarb 2, a rewrite meant to be "language-agnostic from the start" ([issue #95](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/95)), shows no sign of shipping: the last commit on `feature/v2-rust` is from 2023-05-19 (`gh api repos/DanielSWolf/rhubarb-lip-sync/commits?sha=feature/v2-rust`). Plan on 1.14.0.

## 2. CLI and output format

Invocation ([README.adoc L126–243](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/README.adoc?plain=1#L126-L243)):

```
rhubarb -r phonetic -f json --extendedShapes X --machineReadable -o out.json track.wav
```

- **Input:** WAVE or Ogg Vorbis only, given as the last argument (L141–142). The server must convert other formats with ffmpeg first. Audio is resampled internally to the Sphinx rate ([PhoneticRecognizer.cpp L67–70](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/recognition/PhoneticRecognizer.cpp#L67-L70)), so 16 kHz mono 16-bit is enough.
- **`-f json`** gives `{ metadata: { soundFile, duration }, mouthCues: [{ start, end, value }] }`. Times are seconds at 0.01 s resolution, each cue's `end` equals the next cue's `start`, and the duration is truncated to 0.01 s (L311–333, L309). TSV and XML carry the same data (L263–307).
- **`--extendedShapes`** (default `GHX`) picks which of G/H/X may appear; `""` means basic shapes only (L161–165).
- **`--machineReadable`** prints one JSON object per line on stderr (`start`, `progress` with `value` 0..1, `success`, `failure`). This gives the editor a progress bar. The result goes to stdout or `-o` (L218–219, L336–374).
- **`--threads`** defaults to the number of CPU cores (L237–242).
- **Errors:** a message on stderr and a non-zero exit code (L128).
- **Stability:** the CLI follows SemVer (L376–381).

**Mouth shapes** ([README.adoc L72–118](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/README.adoc?plain=1#L72-L118)):

| Shape | Meaning |
| --- | --- |
| A | closed, P/B/M |
| B | slightly open, clenched teeth; most consonants and "EE" |
| C | open; EH, AE |
| D | wide open; AA |
| E | slightly rounded; AO, ER |
| F | puckered; UW, OW, W |
| G (extended) | F/V, teeth on lip |
| H (extended) | long L, tongue showing |
| X (extended) | idle / rest |

Two of the basic shapes double as in-betweens: C is the in-between from A/B to D, and E is the in-between from C/D to F (L91, L99). Rhubarb inserts those in-betweens itself, 4–8 cs long ([tweening.cpp L5–6](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/animation/tweening.cpp#L5-L6), [animationRules.cpp L57–72](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/animation/animationRules.cpp#L57-L72)).

The phone-to-shape rules are in [animationRules.cpp L116–163](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/animation/animationRules.cpp#L116-L163).

When a shape is excluded with `--extendedShapes`, Rhubarb itself swaps in its basic shape: **G→A, H→C, X→A** ([animationRules.cpp L16–19](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/animation/animationRules.cpp#L16-L19), [targetShapeSet.cpp L3–13](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/animation/targetShapeSet.cpp#L3-L13)). Version 1.13 improved the F-sound rules for basic-only output ([CHANGELOG.md L10–12](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/CHANGELOG.md#L10-L12)).

**Recommendation: `--extendedShapes X`.**

- The avatar has no teeth-on-lip drawing (G) and no tongue drawing (H), so we let Rhubarb choose the substitutes with its own rules rather than guessing them ourselves.
- We keep X, because it marks real pauses. Listening reactions and idle behavior can use that signal, and it separates resting from a deliberate `A` closure.

## 3. Shape → engine mapping

### Engine controls (read-only, `E:\Projects\mesh-studio`)

- Parameters `mouthOpen` (0..1) and `mouthForm` (-1 wide "i" … 0 "a" … +1 round "u/o") (`src/engine/rig.js:15-16`).
- The sprite is picked by `mouthShape(open, form)` (`src/engine/sprites.js:53-58`):
  - `open < 0.16` → no sprite; the base image's drawn closed mouth shows (`sprites.js:29`).
  - Otherwise `form` picks a vowel region, with 0.07 hysteresis (`sprites.js:33-40`):

    | Region | Form range | Sprite |
    | --- | --- | --- |
    | i | < -0.55 | `mouth_i` |
    | e | -0.55 … -0.2 | `mouth_a_half`, width ×1.06 |
    | a | -0.2 … 0.35 | `mouth_a` if open ≥ 0.6, else `mouth_a_half` |
    | o | 0.35 … 0.75 | `mouth_o` |
    | u | ≥ 0.75 | `mouth_o`, width ×0.78 |

    (`sprites.js:19-26`)
- Inside the chosen drawing, height is squashed by `open / ref`, clamped to 0.5..1.1 (`sprites.js:163`). The sprite fades in over open 0.16–0.20 (`sprites.js:161`).
- The kana previewer's vowel targets, already tuned for these drawings, are in `src/engine/kana.js:5-12`: a (0.9, 0), i (0.5, -0.85), u (0.4, 0.9), e (0.62, -0.4), o (0.75, 0.6). Its closing "n" keeps the previous form.
- The example avatar has exactly `mouth_a`, `mouth_a_half`, `mouth_i`, `mouth_o` (`projects/my-avatar/built/sprites/`).

### Proposed mapping

| Rhubarb | Meaning | `mouthOpen` | `mouthForm` | Sprite the engine shows | Notes |
| --- | --- | --- | --- | --- | --- |
| X | rest | 0 | hold previous | base closed mouth | pause; can drive idle and Listening logic |
| A | M/B/P closed | 0 | hold previous | base closed mouth | must reach 0 quickly (lip closure is the most visible cue) |
| B | clenched teeth, EE, most consonants | 0.30 | -0.85 | `mouth_i`, squash ≈0.55 | the most common shape; keep it small so consonants don't look like vowels |
| C | open, EH/AE | 0.62 | -0.40 | `mouth_a_half` ×1.06 (engine "e") | same as kana `e` |
| D | wide open, AA | 0.90 | 0 | `mouth_a` | same as kana `a` |
| E | slightly rounded, AO/ER | 0.55 | +0.55 | `mouth_o`, squash ≈0.73 | README: no wider open than C |
| F | puckered, UW/OW/W | 0.40 | +0.90 | `mouth_o` ×0.78 (engine "u") | same as kana `u` |
| G* | F/V | 0.22 | -0.70 | `mouth_i`, small | only if G is enabled; by default Rhubarb sends A instead |
| H* | L | 0.65 | -0.20 | `mouth_a_half` | only if H is enabled; by default Rhubarb sends C |

\* Not produced with `--extendedShapes X`; listed so the table still works if someone draws G/H sprites later.

Store this table as data, ideally per Character. A Pose with different drawings may need different `ref` values, but every Pose shares the same parameters (CONTEXT.md, *Pose*).

### Blending transitions (offline, frame-exact)

Rhubarb cues are step functions that already contain the in-betweens, and its rules deliberately let the mouth "pop open without inbetweens, then close slowly" ([animationRules.cpp L58–60](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/animation/animationRules.cpp#L58-L60)). The existing live lip sync behaves the same way: fast attack (rate 30/s) and slower release (22/s) on `mouthOpen` (`src/engine/motion.js:162`).

The Episode render is frame-by-frame and must allow seeking, so use a **closed-form blend per cue** instead of integrating state over time:

1. At render time `t`, find the cue `i` that contains `t` and its start `s`. Look up target `T_i = (open_i, form_i)` and the previous cue's target `T_{i-1}`.
2. `mouthOpen(t) = lerp(open_{i-1}, open_i, ease((t - s) / τ))`, with `τ = 0.04 s` when opening (`open_i > open_{i-1}`) and `τ = 0.07 s` when closing. Use smoothstep for `ease`, clamped to 0..1. For very short cues, blend from the value actually reached at `s` rather than the full previous target, so the open value never jumps.
3. `mouthForm` switches to `form_i` at `s` without blending. Sprites swap discretely anyway, and blending form across a region boundary would flash an intermediate drawing (e.g. a → e → i). Exceptions: for A/X, keep the previous form so the mouth closes "in the previous shape" (as `kana.js` "n" does); after a long X (> 0.3 s) relax form back to 0.
4. At 30 fps one frame is 33 ms, while Rhubarb in-betweens can be 40 ms ([tweening.cpp L5](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/animation/tweening.cpp#L5)). Sample at the frame's time; do not drop cues shorter than a frame.
5. Inside a Mute-mouth range, the target is X (0, hold). Blend in and out at the range edges with the same `τ`.

The engine already handles the fade at the open threshold (0.16) and the hysteresis, so the editor only has to produce the two parameters per frame.

## 4. Speed on a 30-minute track, and splitting into chunks

- **No published speed figure exists for long files** in the README, the CHANGELOG or the issues. Data points:
  - The author says Rhubarb animated "around 16,000 lines of dialog within a few hours" for Thimbleweed Park ([issue #31, 2018-02-13](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/31)).
  - A user reported a 3-second TTS clip taking about 10 s; the author said recognition is "the vast majority of the processing time" and animation "is very fast" (same issue).
  - Another user measured 2.3 s for one file on Windows against 8.9 s for the Linux binary on similar hardware, file length not stated ([issue #166](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/166)). The author's position: it is "designed for use in the production of video games … when time isn't much of an issue."
  - It is not real-time and cannot become so ([issue #124](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/124), [issue #22](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/22)).
  - **This needs a measurement** (see the HITL suggestion). Plan for minutes per track, run in the background with the `--machineReadable` progress bar, and cache the result by a hash of the audio file.
- **Rhubarb already chunks internally.** It removes DC offset, runs voice activity detection to split the audio into utterances, then recognizes utterances in parallel on a pool of decoders, with threads = min(`--threads`, number of utterances, duration in seconds / 5) ([pocketSphinxTools.cpp L99–162](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/recognition/pocketSphinxTools.cpp#L99-L162)). A 30-minute track gets every core without any help from us.
- **External chunking is possible but not needed.** Recognition is per utterance, so splitting at silences (e.g. ffmpeg `silencedetect`) and adding each chunk's start time to its cues gives nearly the same result. Only the animation smoothing across a split point (timing optimization, static-segment avoidance; [mouthAnimation.cpp L24–34](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/animation/mouthAnimation.cpp#L24-L34)) would differ. Splitting only makes sense for regenerating part of a track or for many tracks at once. In that case the author advises `--threads 1` per process with several processes in parallel ([issue #115](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/115), [issue #171](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/171)).
- **Memory:** an out-of-memory report on a 2.5-minute file came from a self-built 32-bit binary. Official builds are 64-bit ([issue #139](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/139); [CHANGELOG.md L22](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/CHANGELOG.md#L22): "Changed Windows build from 32 bit to 64 bit", v1.11).

## 5. Windows distribution and license

- **Latest release:** v1.14.0 (2025-04-03), asset `Rhubarb-Lip-Sync-1.14.0-Windows.zip`, 87,374,842 bytes ([releases](https://github.com/DanielSWolf/rhubarb-lip-sync/releases/tag/v1.14.0); via `gh api repos/DanielSWolf/rhubarb-lip-sync/releases`). The install steps are "download … unpack anywhere … call `rhubarb`" ([README.adoc L124–128](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/README.adoc?plain=1#L124-L128)).
- **Files:** the exe looks for its models in `res/sphinx` next to itself ([pocketSphinxTools.cpp L171–174](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/rhubarb/src/recognition/pocketSphinxTools.cpp#L171-L174)), so keep the unpacked folder intact. Most of the size is the English model, "about 80MB including dictionary" ([issue #5, 2017-01-12](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/5)).
- **License:** "Rhubarb Lip Sync is released under the MIT license. All its third-party dependencies … under the MIT license, a BSD license, or a similar permissive license … including the creation of commercial software." Generated lip sync data "belongs to you alone" ([LICENSE.md, Summary](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/9b9573cd21b253c9ba58739bbd1aa0b50b991bff/LICENSE.md)).

  **We can bundle it**, keeping `LICENSE.md` (with its third-party notices) next to the binary. Practical choice: don't commit 87 MB to git. Have a setup script (or first run) download the pinned v1.14.0 zip into a tools folder, and make the path configurable.

## 6. Alternatives (if Rhubarb's phonetic mode looks bad on real recordings)

| | lipsync-2d | Allosaurus | wav2vec2 XLSR-53 espeak phoneme model |
| --- | --- | --- | --- |
| What it is | small ConvNeXt-TCN that predicts Rhubarb's 9 shapes directly | universal phone recognizer, "more than 2000 languages" | CTC phoneme recognizer fine-tuned on multilingual Common Voice |
| License | Apache-2.0 code and weights ([README](https://github.com/Lumonopolis/lipsync-2d#license)) | **GPL-3.0** ([repo](https://github.com/xinjli/allosaurus)) | Apache-2.0 ([model card](https://huggingface.co/facebook/wav2vec2-xlsr-53-espeak-cv-ft)) |
| Output | Rhubarb JSON/TSV/XML, so it drops into our pipeline directly | IPA phones with approximate CTC timestamps (`--timestamp=True`; "only an approximation") ([README](https://github.com/xinjli/allosaurus#timestamp)) | phone label string; timing needs extra CTC alignment work |
| Runtime | 6.5 MB ONNX; pip CLI or `lipsync-2d-web` in the browser; claims 11–16× real time in WASM | Python, CPU by default, optional GPU | PyTorch/transformers, large model |
| Languages | trained on en, es, fr, de, zh, ko, ja (no South Asian languages) | universal model `uni2005`, phone inventory narrowed with `--lang <id>` from about 2000 language ids (run `list_lang` to check the owner's languages) | zero-shot cross-lingual ([paper](https://arxiv.org/abs/2109.11680)) |
| Shape logic needed from us | none | phone→shape rules, smoothing, anti-flutter | same as Allosaurus |
| Maturity | created 2026, 0 stars, one author, self-reported benchmarks | ICASSP 2020 paper, last push 2024-04 | Meta research checkpoint |

Sources for the lipsync-2d row: [README](https://github.com/Lumonopolis/lipsync-2d), [BENCHMARKS.md](https://github.com/Lumonopolis/lipsync-2d/blob/main/BENCHMARKS.md); its author's announcement is in [rhubarb issue #174](https://github.com/DanielSWolf/rhubarb-lip-sync/issues/174). Allosaurus source: [README](https://github.com/xinjli/allosaurus).

**Verdict:**

- **lipsync-2d is the only drop-in alternative.** It uses the same output format, needs no Python if the web/ONNX build is used, and its license is clean. It is worth a side-by-side run in the same HITL test, but too new to make the default without that test.
- **Allosaurus and wav2vec2 would mean rebuilding Rhubarb's animation layer** (shape rules, in-betweens, timing optimization) on top of raw phones, plus a Python runtime. Allosaurus's GPL also prevents bundling it with the MIT-licensed app (running it as a separate tool is fine). They make sense only if both Rhubarb and lipsync-2d fail on the owner's languages.

## Open questions this raised

1. **Real-audio quality test (HITL):** run Rhubarb phonetic, and optionally lipsync-2d, on the owner's code-switched recordings and judge them on the avatar. Also time a 30-minute track.
2. **Mic bleed:** if both speakers record in the same room, each track contains the other voice faintly, and Rhubarb's high rate of mouth movement during silence would make the listening avatar talk. Options: gate the lip sync on relative loudness between tracks (the server has all tracks), use an automatic Mute-mouth, or record in separate rooms. This needs a decision.
3. **Per-Character mouth tuning:** should the shape→(open, form) table be editable per Character, for avatars whose drawings differ from my-avatar's?
