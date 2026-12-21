# Decoding video frame-exactly and feeding frames to ffmpeg

Research for [#4](https://github.com/nur-zaman/puff-editor/issues/4). Date: 2026-12-21. Vocabulary: see `CONTEXT.md`.

## Answer

**Input (Background track / Overlay videos):** decode in the browser with **WebCodecs through [Mediabunny](https://github.com/Vanilagy/mediabunny)** (MPL-2.0). It demuxes MP4/MOV/WebM/MKV and its `VideoSampleSink` / `CanvasSink` return "the last sample with a timestamp less than or equal to the search timestamp" ([docs](https://mediabunny.dev/guide/media-sinks)). That is exactly the frame on screen at time *t*, and the preview and the render use the same code. Don't render from a seeked `<video>`: its timing is "best effort" ([rVFC spec](https://wicg.github.io/video-rvfc/#introduction)), and Remotion marks HTML5-video rendering "Not guaranteed" frame-accurate ([Remotion](https://www.remotion.dev/docs/video-tags)). Use ffmpeg on the server only as a fallback, to transcode media the browser can't decode.

**Output:** the browser renders each composited 1920x1080 frame, reads it back as raw **RGBA**, and **POSTs batches of frames to a Vite middleware**. The middleware writes them into **ffmpeg's stdin** (`-f rawvideo -pix_fmt rgba`) and waits for `'drain'`, which gives backpressure. The same ffmpeg process mixes the Speaker tracks from disk with `amix`. One pipeline serves both outputs, H.264 MP4 and ProRes 4444. Rejected: in-browser WebCodecs encode (the codec registry has no ProRes, [registry](https://www.w3.org/TR/webcodecs-codec-registry/)) and headless Playwright/Puppeteer (an extra browser for no gain, since the user's tab can render offline).

**Throughput (measured on this machine: Ryzen 5 7600, Arc B580, ffmpeg 8.0):** ffmpeg plus localhost transport sustain about **70 fps for libx264 medium** and about **45 fps for ProRes 4444**. The browser's per-frame render and readback cost isn't measured yet. A 54k-frame Episode should take roughly **15–30 min for MP4** and **at least 20 min for the Alpha export**, and the Alpha export file can be **tens of GB**.

## 1. Getting the exact source frame at time t

### Frame-time mapping (needed for any approach)

The output frame *n* is at `t = n / 30` s. For a looping clip placed at `clipStart` with in-point `in` and loop length `D`:

```
srcTime = in + ((t - clipStart) mod D)
frame   = the decoded frame with the largest timestamp <= srcTime   (small epsilon, e.g. 1 µs)
```

WebCodecs timestamps are integer microseconds ("Presentation Timestamp … in microseconds", [WebCodecs §Definitions](https://www.w3.org/TR/webcodecs/#definitions)), so compute in µs to avoid float drift over 54k frames. The "largest timestamp ≤ t" rule also handles variable-frame-rate phone clips and 24/25/60 fps sources.

### Option A (recommended): WebCodecs + demuxer, via Mediabunny

- WebCodecs only decodes. Encoded media "is not containerized" ([WebCodecs codec strings](https://www.w3.org/TR/webcodecs/)), so a demuxer is required ([web-demuxer README](https://github.com/bilibili/web-demuxer): "WebCodecs provides decoding capabilities but lacks demuxing functionality").
- Seeking rules you'd otherwise have to implement yourself: after `configure()` or `flush()` the decoder sets `[[key chunk required]]`, and a non-key chunk then throws `DataError` ([configure](https://www.w3.org/TR/webcodecs/#dom-videodecoder-configure), [flush](https://www.w3.org/TR/webcodecs/#dom-videodecoder-flush), [decode](https://www.w3.org/TR/webcodecs/#dom-videodecoder-decode)). So a seek means: go back to the previous key frame, decode forward, and drop frames until the target. Output is in presentation order, and frames must be `close()`d promptly or "decoding [can] stall" ([decode note](https://www.w3.org/TR/webcodecs/#dom-videodecoder-decode)).
- **Mediabunny** wraps all of this. Its container support is "Read and write MP4, MOV, WebM, MKV, HLS, WAVE, MP3, Ogg, ADTS, FLAC, MPEG-TS", it is built on WebCodecs, and it is MPL-2.0 ([repo](https://github.com/Vanilagy/mediabunny)). Its sinks provide `getSample(t)` (last sample ≤ t), `samples(start, end)` (a forward iterator in presentation order) and `samplesAtTimestamps(ts)`, which "avoids decoding the same packet twice". `CanvasSink` can also resize and keeps a canvas pool (`poolSize`) so VRAM use stays constant ([media sinks](https://mediabunny.dev/guide/media-sinks)).
- Precedent: Remotion's newest `<Video>` (`@remotion/media`) is "built on Mediabunny and WebCodecs", rated "Frame-perfect", supports loop, and is its fastest renderer ([Remotion video tags](https://www.remotion.dev/docs/video-tags)).
- Render loop: for each active clip, keep one forward iterator (`samplesAtTimestamps` with a generator of the clip's per-output-frame `srcTime`s). When the loop wraps, start a new iterator at `in`. Preview scrubbing uses `getSample(t)`.
- Lower-level alternatives, if Mediabunny is ever unsuitable: [mp4box.js](https://github.com/gpac/mp4box.js) (BSD-3, MP4 only, gives samples with RAP flags) and [web-demuxer](https://github.com/bilibili/web-demuxer) (MIT plus LGPL ffmpeg wasm; mp4/mov/mkv/webm/…; `seek()` and `read()` return `EncodedVideoChunk`s).

### Option B (rejected): seeking an `HTMLVideoElement` + `requestVideoFrameCallback`

- rVFC exposes `mediaTime`, "the media presentation timestamp (PTS) in seconds of the frame presented". Callbacks are "best effort": "a callback can occasionally be fired one v-sync late" and "we might not get a callback for every frame". There are "no strict timing guarantees" ([rVFC §1](https://wicg.github.io/video-rvfc/#introduction), [§2.2](https://wicg.github.io/video-rvfc/#dom-videoframecallbackmetadata-mediatime)). The spec says nothing about frame-accurate seeking.
- Remotion rates `<Html5Video>` frame accuracy "Not guaranteed" ([Remotion](https://www.remotion.dev/docs/video-tags)). Seeking 54k times is also slow. Fine for live preview, not for the Episode render.

### Option C (fallback only): ffmpeg extracts frames on the Node server

- Remotion's `<OffthreadVideo>` does this: it "extracts the exact frame from the video" "outside the browser using FFmpeg", as BMP, or as PNG when transparency is needed, which slows the render ([OffthreadVideo](https://www.remotion.dev/docs/offthreadvideo)). It is frame-accurate, but every frame makes a server→browser→server round trip of decoded pixels, and Remotion's version "does not implement the `loop` property".
- Use ffmpeg instead **on import** to transcode a file WebCodecs can't decode (e.g. ProRes or some HEVC inputs; the registry covers only AV1, AVC, HEVC, VP8, VP9, [registry](https://www.w3.org/TR/webcodecs-codec-registry/)) into H.264, after which Option A applies:
  `ffmpeg -i in.mov -c:v libx264 -preset fast -crf 16 -pix_fmt yuv420p -g 30 -an proxy.mp4`
  (`-g 30` = a key frame every second, so seeks are short).

## 2. Getting composited frames and audio into ffmpeg

### Option A (recommended): raw RGBA → HTTP POST batches → ffmpeg stdin

- **Readback.** From the render canvas, use `getImageData` (2D) or `gl.readPixels` (WebGL) into a reusable `Uint8Array`. For a `VideoFrame`, `copyTo(buffer, {format: "RGBA"})` converts to RGBA ([MDN copyTo](https://developer.mozilla.org/en-US/docs/Web/API/VideoFrame/copyTo)). One frame is 1920×1080×4 = 8,294,400 bytes.
- **Transport.** Plain `fetch` POSTs of whole buffers, a few frames per request (4 frames ≈ 33 MB). Don't stream a single request body: Chrome rejects streaming uploads "if the connection is HTTP/1.x" ([Chrome: streaming requests](https://developer.chrome.com/docs/capabilities/web-apis/fetch-streaming-requests)), and the Vite dev server is HTTP/1.1. Don't use Vite's HMR websocket either: mesh-studio's `live-relay.ts` uses `server.ws` for small JSON events only. Add a connect middleware like `local-projects.ts` (`server.middlewares.use(...)`):
  - `POST /api/render` → spawn ffmpeg (args below) and return a job id
  - `POST /api/render/:id/frames` → `for await (chunk of req) if (!ff.stdin.write(chunk)) await once(ff.stdin,'drain')`, then respond. The browser awaits the response before sending the next batch, so backpressure is end-to-end.
  - `POST /api/render/:id/finish` → `ff.stdin.end()`, wait for exit, report the output path. `DELETE` → kill ffmpeg and delete the partial file.
- **Background tabs.** Drive the loop with `await` on fetch/decoder promises, not `requestAnimationFrame` or `setTimeout`. rAF "will wait for the page to be visible", and timers in a page hidden for over five minutes are checked "once per minute" ([Chrome timer throttling](https://developer.chrome.com/blog/timer-throttling-in-chrome-88)).
- **Audio.** Don't send audio from the browser. ffmpeg reads the Speaker track files from disk and mixes them with `amix` (`weights` per track, `normalize=0` so per-track volumes stay literal; [ffmpeg amix](https://ffmpeg.org/ffmpeg-filters.html#amix)). Per-track volume is a weight. Episode trimming for Shorts can use `-ss`/`-t` per input, or `atrim`.

### Option B (rejected): encode in the browser with WebCodecs

It would avoid sending 8 MB/frame, but the WebCodecs codec registry has no ProRes (only AV1, AVC, HEVC, VP8, VP9, [registry](https://www.w3.org/TR/webcodecs-codec-registry/)), so the Alpha export would still need ffmpeg. Two output pipelines for one gain isn't worth it. If transport ever becomes the bottleneck, revisit this for the MP4 path only (Mediabunny can mux MP4, [repo](https://github.com/Vanilagy/mediabunny)).

### Option C (rejected): headless Playwright/Puppeteer

That's Remotion's model, needed there because it renders without a user present. Puff Editor always has the user's Chromium tab open on the same machine, so a headless browser only adds a second copy of the app, a Chromium download, and a second WebGL context. Revisit only if "render while the editor is closed" ever becomes a requirement.

## 3. Exact ffmpeg command lines

Both were run on this machine (ffmpeg 8.0 gyan.dev full build) and checked with `ffprobe`. Frames arrive on stdin as `rgba`, 1920x1080, 30 fps (rawvideo demuxer: `video_size` "must be specified explicitly", default framerate 25, [ffmpeg-formats §rawvideo](https://ffmpeg.org/ffmpeg-formats.html#rawvideo)).

### Episode render: H.264 1080p30 MP4 + AAC (two Speaker tracks shown, N in general)

```
ffmpeg -hide_banner -y
  -f rawvideo -pix_fmt rgba -s 1920x1080 -framerate 30 -i pipe:0
  -i speaker1.wav -i speaker2.wav
  -filter_complex "[0:v]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709[v];[1:a][2:a]amix=inputs=2:duration=longest:normalize=0:weights=1 0.8,aresample=48000[a]"
  -map "[v]" -map "[a]"
  -c:v libx264 -preset medium -crf 18 -profile:v high
  -c:a aac -b:a 192k -ar 48000 -ac 2
  -movflags +faststart -shortest
  episode.mp4
```

Notes:
- `scale=out_color_matrix=bt709` plus `setparams` matter. Without them the RGB→YUV conversion and the stream tags are not BT.709 (verified: `-colorspace` etc. as output options alone left primaries/transfer `unknown`; with `setparams` ffprobe reports `bt709/bt709/bt709, tv`).
- `-movflags +faststart` "move[s] the index (moov atom) to the beginning of the file" ([ffmpeg-formats §mov](https://ffmpeg.org/ffmpeg-formats.html#Options-8)).
- `-shortest` ends at the video length if the audio runs longer. The video frame count is authoritative.
- Native `aac`: `-b` selects CBR, default 128 kbps ([ffmpeg-codecs §aac](https://ffmpeg.org/ffmpeg-codecs.html#aac)).
- Faster option on this PC: replace the encoder with `-c:v h264_qsv -global_quality 20` (Arc B580), or use `-preset veryfast`.

### Alpha export: ProRes 4444 with alpha, .mov, for DaVinci Resolve

```
ffmpeg -hide_banner -y
  -f rawvideo -pix_fmt rgba -s 1920x1080 -framerate 30 -i pipe:0
  -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -alpha_bits 16 -vendor apl0
  -colorspace bt709 -color_primaries bt709 -color_trc bt709
  avatars_alpha.mov
```

Notes:
- `prores_ks` is the only ffmpeg ProRes encoder whose pixel formats include alpha (`yuv422p10le yuv444p10le yuva444p10le`, local `ffmpeg -h encoder=prores_ks`). `alpha_bits`: "0, 8 and 16 … 0 to disable alpha". `vendor apl0` "would claim the stream was produced by the Apple encoder", which some apps check ([ffmpeg-codecs §ProRes](https://ffmpeg.org/ffmpeg-codecs.html#ProRes)).
- Verified: ffprobe shows `codec_tag=ap4h, profile=4444, pix_fmt=yuva444p12le`, and decoding back to RGBA preserved alpha 0 and 255 pixel-exactly.
- Add audio with `-i … -c:a pcm_s16le` if a reference track is wanted in Resolve (MOV + PCM is the norm for ProRes).
- Resolve: ProRes 4444 is one of the formats Resolve handles with alpha. Imported clips have **Clip Attributes → Alpha Mode** (None / Premultiplied / Straight / Invert). Per forum reports, a wrong mode shows as dark fringes on edges ([Blackmagic forum thread](https://forum.blackmagicdesign.com/viewtopic.php?p=1156440); I couldn't fetch the official manual page, so this is not verified against a primary source). See fog below.

## 4. Throughput for a 30-minute Episode (54,000 frames)

Measured on this PC (AMD Ryzen 5 7600, 6C/12T; Intel Arc B580; ffmpeg 8.0). The commands are in the scratch benchmark: lavfi `testsrc2` RGBA piped to the encoder, and a Node HTTP server receiving 4-frame POSTs from Node `fetch` and writing to ffmpeg stdin.

| Stage | fps | 54k frames |
|---|---|---|
| Localhost HTTP transport only (Node→Node, 4 frames/POST) | 135 fps (~1.1 GB/s) | 7 min |
| Pipe → libx264 medium CRF 18 (synthetic) | 114 fps | 8 min |
| HTTP → libx264 medium CRF 18 (noisier content) | 73 fps | 12 min |
| Pipe → libx264 veryfast | 184 fps | 5 min |
| Pipe → h264_qsv (Arc B580) | 239 fps | 4 min |
| HTTP/pipe → prores_ks 4444 | 45–47 fps | 20 min |

Not measured: the browser's per-frame cost (rig evaluation, WebGL draw, video decode of up to a few Background/Overlay clips, readback of 8 MB, and a browser `fetch` instead of Node's). Chrome's hardware H.264 decode of 1080p30 sources should run well above 30 fps, but that's an assumption. If the browser does ~40–60 fps, the **Episode render takes ~15–25 min** (close to or faster than real time), and the **Alpha export ~20–25 min, limited by the ProRes encoder**.

**Disk:** Apple's target for ProRes 4444 at 1080p29.97 is ~330 Mbps ([Apple ProRes white paper](https://www.apple.com/euro/final-cut-pro/f/generic/docs/Apple_ProRes_White_Paper.pdf)), i.e. ~74 GB for 30 min. prores_ks on a full-frame test pattern produced ~150 Mbps (1.13 GB/min), so ~34 GB. Mostly transparent avatar frames should be far smaller, but that isn't measured.

## Fog / follow-ups this surfaced

- **Premultiplied vs straight alpha.** `getImageData` and WebGL readback with `premultipliedAlpha: true` give different alpha conventions. The renderer must pick one, and the Alpha export instructions must tell the user which Alpha Mode to set in Resolve. Verify in Resolve on Windows with a real export.
- **Browser-side render cost per frame** (rig + compositing + readback) is the unknown that decides real render time. Measure it in the first render prototype.
- **ProRes file size** for a realistic avatar-only frame. If it's too large, consider `-profile:v 4444` with `-bits_per_mb`, or offering per-segment exports.
- **Unsupported input codecs** (ProRes/HEVC inputs from phones or editors) need an import-time proxy transcode step. That decides whether the Background/Overlay import flow has a "processing…" state.
- **Mediabunny is MPL-2.0** (file-level copyleft). That's fine for an MIT app using it unmodified as a dependency, but note it in the README/licenses.
