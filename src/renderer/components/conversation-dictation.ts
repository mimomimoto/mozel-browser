// Dictation into a conversation's field: main grants the microphone for one recording, the program the user named
// writes it out, and the words land at the caret.

import { DICTATION_MAX_MS, DICTATION_RATE, wavOf } from '../../shared/voice.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import type { Instance } from './conversation-instance.ts';
import type { ConversationHost } from './conversation.ts';

/** Records what is said and writes it into the field. */
export class ConversationDictation {
  private readonly host: ConversationHost;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /**
   * First press: main grants the microphone for this one dictation and recording starts. Second press: the recording
   * goes to the user's program and the transcript is written at the caret. Escape in the field discards it.
   */
  async dictate(inst: Instance): Promise<void> {
    if (inst.voiceWriting) return;
    if (inst.voice) return this.heard(inst);
    if (!this.host.dictates) return this.host.deps.report('No program is named for voice input: Settings › Agents, “Dictation”');
    try {
      const leave = await api.invoke('voice:begin');
      // No message: main already showed its own card (macOS keeps the microphone from Mozel).
      if (!leave.ok) return leave.message ? this.host.deps.report(leave.message) : undefined;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      // Cancelled, or started twice, while permission was being asked.
      if (inst.voice || !this.host.instances.has(inst.itemId)) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const recorder = new MediaRecorder(stream);
      const voice = { stream, recorder, chunks: [] as Blob[], since: Date.now(), tick: 0, stop: 0 };
      recorder.addEventListener('dataavailable', (event) => {
        if (event.data.size > 0) voice.chunks.push(event.data);
      });
      recorder.start();
      voice.tick = window.setInterval(() => this.voiceClock(inst), 500);
      voice.stop = window.setTimeout(() => void this.heard(inst), DICTATION_MAX_MS);
      inst.voice = voice;
      inst.saysEl.textContent = 'Listening';
      inst.input.focus({ preventScroll: true });
    } catch (error) {
      void api.invoke('voice:end').catch(() => undefined);
      const name = error instanceof DOMException ? error.name : '';
      this.host.deps.report(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'The microphone may not be used: allow Mozel under Privacy & Security › Microphone in the system’s settings'
          : name === 'NotFoundError'
            ? 'No microphone was found'
            : error,
      );
    }
    this.host.field.redrawBar(inst);
  }

  /** Updates the listening time without redrawing the button, which may hold the keyboard. */
  private voiceClock(inst: Instance): void {
    if (!inst.voice || !inst.voiceTime) return;
    const seconds = Math.floor((Date.now() - inst.voice.since) / 1000);
    inst.voiceTime.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  private quiet(inst: Instance): { recorder: MediaRecorder; chunks: Blob[] } | null {
    const voice = inst.voice;
    if (!voice) return null;
    inst.voice = null;
    window.clearInterval(voice.tick);
    window.clearTimeout(voice.stop);
    return voice;
  }

  /** Discards a dictation: nothing is kept or transcribed. */
  letGo(inst: Instance): void {
    const voice = this.quiet(inst);
    if (!voice) return;
    try {
      if (voice.recorder.state !== 'inactive') voice.recorder.stop();
    } catch {
      // Already at rest.
    }
    for (const track of voice.recorder.stream.getTracks()) track.stop();
    void api.invoke('voice:end').catch(() => undefined);
    inst.saysEl.textContent = 'Dictation let go';
    this.host.field.redrawBar(inst);
  }

  private async heard(inst: Instance): Promise<void> {
    const voice = this.quiet(inst);
    if (!voice) return;
    inst.voiceWriting = true;
    this.host.field.redrawBar(inst);
    try {
      const recorded = await new Promise<Blob>((resolve) => {
        voice.recorder.addEventListener('stop', () => resolve(new Blob(voice.chunks, { type: voice.recorder.mimeType })), { once: true });
        if (voice.recorder.state === 'inactive') resolve(new Blob(voice.chunks, { type: voice.recorder.mimeType }));
        else voice.recorder.stop();
      });
      for (const track of voice.recorder.stream.getTracks()) track.stop();
      if (recorded.size === 0) throw new Error('Nothing was recorded');
      const { text } = await api.invoke('voice:write', { wav: await base64Of(await wavFrom(recorded)) });
      if (text === '') {
        this.host.deps.report('Nothing was heard');
      } else if (this.host.instances.has(inst.itemId)) {
        this.host.field.writeIn(inst, `${text} `);
        inst.saysEl.textContent = 'Written into the field';
      }
    } catch (error) {
      void api.invoke('voice:end').catch(() => undefined);
      this.host.deps.report(error);
    }
    inst.voiceWriting = false;
    this.host.field.redrawBar(inst);
    inst.input.focus({ preventScroll: true });
  }

  voiceSign(inst: Instance): HTMLButtonElement {
    const listening = inst.voice !== null;
    inst.voiceTime = listening ? h('span', { class: 'cv-voice-time' }, '0:00') : null;
    // While an approval waits, speech would be taken as a refusal: dictation is disabled.
    const approval = inst.loaded ? this.host.asks.asked(inst, inst.loaded.thread)?.kind === 'permission' : false;
    const sign = h(
      'button',
      {
        class: `iconbtn sm cv-tool cv-voice${listening ? ' on' : ''}${this.host.dictates ? '' : ' unset'}`,
        type: 'button',
        disabled: inst.voiceWriting || (approval && !listening),
        // Without a dictation program set, a press says where to set one instead of listening.
        title: inst.voiceWriting ? 'Transcribing…' : listening ? 'Finish voice input' : 'Start voice input',
        attrs: { 'aria-pressed': String(listening), 'aria-label': inst.voiceWriting ? 'Transcribing' : listening ? 'Finish voice input' : 'Start voice input', ...(inst.voiceWriting ? { 'aria-busy': 'true' } : {}) },
        on: { click: () => void this.dictate(inst) },
      },
      icon('mic', 14),
      inst.voiceTime,
    );
    this.voiceClock(inst);
    return sign;
  }
}

/** The recording as mono 16 kHz WAV, cut to a dictation's maximum length. Decoding at that rate resamples and mixes it. */
async function wavFrom(recorded: Blob): Promise<Uint8Array> {
  const context = new OfflineAudioContext(1, DICTATION_RATE, DICTATION_RATE);
  const audio = await context.decodeAudioData(await recorded.arrayBuffer());
  const length = Math.min(audio.length, (DICTATION_MAX_MS / 1000 + 2) * DICTATION_RATE);
  const mono = new Float32Array(length);
  for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
    const data = audio.getChannelData(channel);
    for (let i = 0; i < length; i += 1) mono[i] = mono[i]! + data[i]! / audio.numberOfChannels;
  }
  return wavOf(mono);
}

function base64Of(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((typeof reader.result === 'string' ? reader.result : '').replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('The recording could not be read'));
    reader.readAsDataURL(new Blob([bytes as BlobPart]));
  });
}
