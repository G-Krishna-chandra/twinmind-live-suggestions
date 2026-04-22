/**
 * Audio capture using MediaRecorder.
 *
 * Each cycle, we stop the current recorder and — once its 'stop' event has
 * fired — start a fresh one. Stopping causes MediaRecorder to emit a complete,
 * self-contained WebM file, which is what Whisper needs. A long-lived recorder
 * with timeslice emits only the first chunk with a container header;
 * subsequent flushes produce headerless blobs that Whisper rejects.
 *
 * Sequential stop→start (rather than overlapping two recorders on the same
 * stream) avoids a subtle race in Chromium where simultaneous recorders on
 * one track can stall the new recorder's `dataavailable` event indefinitely,
 * which manifested as transcription working only for the first chunk.
 *
 * We also run a lightweight VAD via an AnalyserNode tapped off the same
 * MediaStream. If the peak RMS during a cycle is below SILENCE_THRESHOLD, we
 * drop the blob without sending it to Whisper — this prevents the classic
 * Whisper-hallucinating-"Thank you."/"Hello." artifacts on silent audio.
 */

/** RMS threshold below which a chunk is considered silence. ~-40dBFS. */
const SILENCE_THRESHOLD = 0.012;

type OnChunkReady = (blob: Blob) => void;

export class AudioCapture {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private mimeType: string = 'audio/webm';
  private onChunk: OnChunkReady;
  private intervalMs: number;
  private running = false;

  // VAD internals — one AudioContext per capture, shared across recorder cycles.
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private vadSampler: ReturnType<typeof setInterval> | null = null;
  private vadBuffer: Float32Array | null = null;
  /** Peak RMS seen since the current recorder started. Reset on each cycle. */
  private currentCyclePeak = 0;

  constructor(onChunk: OnChunkReady, intervalSeconds: number = 30) {
    this.onChunk = onChunk;
    this.intervalMs = intervalSeconds * 1000;
  }

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16000,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    this.mimeType = this.pickMimeType();
    this.running = true;
    this.initVad();
    this.startRecorder();

    this.intervalId = setInterval(() => this.cycle(), this.intervalMs);
  }

  /** Tap the MediaStream with a Web Audio AnalyserNode to measure RMS over time. */
  private initVad(): void {
    if (!this.stream) return;
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.audioCtx = new Ctx();
      const source = this.audioCtx.createMediaStreamSource(this.stream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 1024;
      source.connect(this.analyser);
      this.vadBuffer = new Float32Array(this.analyser.fftSize);

      // ~30Hz sampling is plenty to catch speech peaks; cheap on CPU.
      this.vadSampler = setInterval(() => {
        if (!this.analyser || !this.vadBuffer) return;
        // Cast: the DOM types insist on Float32Array<ArrayBuffer> vs our
        // Float32Array<ArrayBufferLike>, but they're structurally identical.
        this.analyser.getFloatTimeDomainData(this.vadBuffer as Float32Array<ArrayBuffer>);
        let sum = 0;
        for (let i = 0; i < this.vadBuffer.length; i++) {
          const s = this.vadBuffer[i];
          sum += s * s;
        }
        const rms = Math.sqrt(sum / this.vadBuffer.length);
        if (rms > this.currentCyclePeak) this.currentCyclePeak = rms;
      }, 33);
    } catch (err) {
      // VAD is best-effort — if Web Audio isn't available, fall back to sending
      // every chunk. Users will still see transcription, just with occasional
      // hallucinations from Whisper during silence.
      console.warn('[audio] VAD init failed, proceeding without silence gating:', err);
    }
  }

  /** Force an immediate chunk emit (used by manual refresh). */
  flush(): void {
    this.cycle();
  }

  stop(): void {
    this.running = false;

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    if (this.vadSampler) {
      clearInterval(this.vadSampler);
      this.vadSampler = null;
    }
    this.analyser = null;
    this.vadBuffer = null;
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }

    if (this.recorder && this.recorder.state === 'recording') {
      this.recorder.stop(); // emits final chunk via its onstop handler
    }
    this.recorder = null;

    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }

  setInterval(seconds: number): void {
    this.intervalMs = seconds * 1000;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = setInterval(() => this.cycle(), this.intervalMs);
    }
  }

  // ------------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------------

  private startRecorder(): void {
    if (!this.stream || !this.running) return;

    // Reset VAD peak for the fresh cycle.
    this.currentCyclePeak = 0;

    // Each recorder owns its own chunks array via closure — avoids races
    // when an old recorder finishes after a new one has already started.
    const localChunks: Blob[] = [];
    const recorder = new MediaRecorder(this.stream, { mimeType: this.mimeType });
    // Snapshot the analyser ref so the 'stop' listener reads the peak that
    // belonged to THIS cycle, not whatever cycle is running when it fires.
    const peakRef = { value: 0 };
    const captureCyclePeak = () => {
      peakRef.value = this.currentCyclePeak;
    };
    // Poll peak right before stop fires — the cycle() method already stops the
    // recorder, so we just snapshot in the last tick.
    const snapshotInterval = setInterval(captureCyclePeak, 50);

    recorder.addEventListener('dataavailable', (e) => {
      if (e.data.size > 0) localChunks.push(e.data);
    });

    recorder.addEventListener('stop', () => {
      clearInterval(snapshotInterval);
      captureCyclePeak(); // final snapshot
      if (localChunks.length === 0) return;
      const blob = new Blob(localChunks, { type: this.mimeType });
      // Skip tiny blobs (<~0.5s of silence) — Whisper rejects them.
      if (blob.size < 4000) return;
      // Skip silence — prevents Whisper from hallucinating "Thank you." etc.
      // If VAD failed to initialize, peakRef stays 0 and we can't gate; we
      // still send the chunk (graceful fallback).
      if (this.analyser && peakRef.value < SILENCE_THRESHOLD) {
        return;
      }
      this.onChunk(blob);
    });

    recorder.start(); // no timeslice; single data event fires on stop
    this.recorder = recorder;
  }

  /** Stop the current recorder (emits its blob) and start a fresh one. */
  private cycle(): void {
    if (!this.running) return;

    const old = this.recorder;
    this.recorder = null;

    if (!old || old.state !== 'recording') {
      this.startRecorder();
      return;
    }

    // Wait for the old recorder to fully finalize before spinning up a new
    // one on the same MediaStream — two live recorders sharing a track
    // reliably breaks the second recorder's event pump in Chromium.
    old.addEventListener(
      'stop',
      () => {
        if (this.running && !this.recorder) this.startRecorder();
      },
      { once: true },
    );
    old.stop();
  }

  private pickMimeType(): string {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4',
    ];
    for (const type of candidates) {
      if (MediaRecorder.isTypeSupported(type)) return type;
    }
    return 'audio/webm';
  }
}
