// Short UI cues. Create the Web Audio context only after a user gesture.
const modes = ['off', 'response', 'on'];
const responseEvents = ['SessionStart', 'PermissionRequest', 'Stop', 'SubagentStop', 'Interrupt'];
const cues = {
  SessionStart: [440, 660, 880], UserPromptSubmit: [523, 784],
  PermissionRequest: [740, 554], PostToolUse: [784, 988], PostToolUseFailure: [220, 165],
  PreToolUse: [1175], SessionEnd: [660, 440, 330], Stop: [294], SubagentStop: [330]
};

export class AudioManager {
  mode = 'off';
  volume = 0.65;

  async toggle() {
    const mode = modes[(modes.indexOf(this.mode) + 1) % modes.length];
    if (mode !== 'off') {
      this.context ??= new AudioContext();
      await this.context.resume();
    }
    this.mode = mode;
  }

  play(event) {
    if (this.mode === 'off' || (this.mode === 'response' && !responseEvents.includes(event))) return;
    const context = this.context;
    if (!context || !this.volume) return;
    const time = context.currentTime;
    if (time - this.last < 0.05) return;
    this.last = time;
    (cues[event] || [587]).forEach((frequency, i) => {
      const start = time + i * 0.07;
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(this.volume * 0.1, start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.2);
      tone.connect(gain).connect(context.destination);
      tone.start(start);
      tone.stop(start + 0.21);
    });
  }
}
