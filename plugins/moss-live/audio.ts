/**
 * moss-live 前端音频引擎：全双工采集/播放（浏览器 ↔ 服务端代理 ↔ MOSS-Live）。
 *
 * 上行：getUserMedia(16k) → AudioWorklet 重采样 → PCM16 帧 → WS 二进制
 * （浏览器 AudioContext 默认 44.1/48k，MOSS 要 16k PCM16 S16LE，重采样在 worklet 里做）
 * 下行：WS 二进制（PCM16 48k）→ AudioWorklet 播放队列（欠饱和静音填充）
 *
 * 重采样实现（linear 插值）内联成 worklet 字符串，避免额外文件与构建依赖。
 */

const CAPTURE_WORKLET = `
class MossCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;   // e.g. 48000/16000 = 3
    this.pos = 0;                      // 浮点读指针（相对输入块）
    this.buf = null;
    this.len = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    // 线性插值降采样到 16k，按 320 样本（20ms）一块发
    const out = [];
    while (this.pos + 1 < ch.length) {
      const i = Math.floor(this.pos), frac = this.pos - i;
      out.push(ch[i] * (1 - frac) + ch[i + 1] * frac);
      this.pos += this.ratio;
      if (out.length >= 320) { this.post(out.splice(0, 320)); }
    }
    this.pos -= ch.length;
    if (out.length) this.post(out);
    return true;
  }
  post(arr) {
    const pcm = new Int16Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      const v = Math.max(-1, Math.min(1, arr[i]));
      pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    this.port.postMessage(pcm.buffer, [pcm.buffer]);
  }
}
registerProcessor('moss-capture', MossCapture);
`;

const PLAY_WORKLET = `
class MossPlay extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];       // 待播 Int16Array（48k）
    this.qSamples = 0;
    this.port.onmessage = (e) => {
      const pcm = new Int16Array(e.data);
      this.queue.push(pcm); this.qSamples += pcm.length;
      // 播放侧缓冲上限 2s（防弱网堆积：丢老的）
      if (this.qSamples > sampleRate * 2) {
        while (this.queue.length && this.qSamples > sampleRate) {
          this.qSamples -= this.queue.shift().length;
        }
      }
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0][0];
    let i = 0;
    while (i < out.length && this.queue.length) {
      const blk = this.queue[0];
      const take = Math.min(blk.length - this.off, out.length - i);
      for (let k = 0; k < take; k++) out[i + k] = blk[this.off + k] / 32768;
      i += take; this.off += take; this.qSamples -= take;
      if (this.off >= blk.length) { this.queue.shift(); this.off = 0; }
    }
    if (i < out.length) out.fill(0, i);
    return true;
  }
}
registerProcessor('moss-play', MossPlay);
`;

export type MossEvents = {
  onTranscript?: (who: 'user' | 'ai', text: string, final: boolean) => void;
  onState?: (state: 'connecting' | 'live' | 'closed' | 'error') => void;
  onLevel?: (level: number) => void; // 0..1 麦克风音量
  onError?: (msg: string) => void;
};

/** 通话会话：一次 start() 对应一条服务端会话 + 一条 WS 代理连接 */
export class MossLiveCall {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: any = null;            // AudioWorkletNode | ScriptProcessorNode
  private playNode: any = null;        // AudioWorkletNode | ScriptProcessorNode
  private hasWorklet = false;
  // ScriptProcessor 降级路径的状态（老 WebView 无 AudioWorklet 时用）
  private spPlayQueue: Int16Array[] = [];
  private spPlaySamples = 0;
  private spPlayOff = 0;
  private micTail: Float32Array | null = null;
  private micPos = 0;
  private sid = '';
  private ev: MossEvents = {};
  private micOn = true;
  private closed = false;
  private levelTimer: number | null = null;
  private pingTimer: number | null = null;

  on(ev: MossEvents) { this.ev = ev; }

  get isMicOn() { return this.micOn; }

  /** 建会话 + 开麦 + 连代理。persona 见人设卡（导演人格）。 */
  async start(opts: { persona?: { name: string; prompt?: string }; instructions?: string } = {}): Promise<void> {
    this.closed = false;
    this.ev.onState?.('connecting');
    // 1. REST 建上游会话
    const res = await fetch('/api/moss-live/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error === 'api_key_missing' ? '未配置 MOSS API Key' : `会话建立失败: ${j.error ?? res.status}`);
    }
    const { sessionId } = await res.json();
    this.sid = sessionId;
    // 2. 浏览器音频基建（老 WebView 无 AudioWorklet 时走 ScriptProcessor 降级）
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    this.ctx = new AC();
    await this.ctx.resume();
    // 非安全上下文（HTTP+IP 访问的安卓壳/浏览器）navigator.mediaDevices 为 undefined：
    // 直接抛友好错误（teardown 兜底），不裸崩 "reading 'getUserMedia'"
    if (!navigator.mediaDevices?.getUserMedia) {
      this.teardown('mic_unsupported');
      throw new Error('当前环境无法访问麦克风（需 HTTPS 或本地 localhost）。请用 https 地址或本机 127.0.0.1 打开页面。');
    }
    this.hasWorklet = !!(this.ctx as any).audioWorklet?.addModule;
    if (this.hasWorklet) {
      try {
        await this.ctx.audioWorklet.addModule('data:text/javascript;base64,' + btoa(CAPTURE_WORKLET));
        await this.ctx.audioWorklet.addModule('data:text/javascript;base64,' + btoa(PLAY_WORKLET));
      } catch (e) {
        this.hasWorklet = false; // worklet 加载失败也降级
      }
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    // 3. 连代理 WS
    await new Promise<void>((ok, fail) => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      this.ws = new WebSocket(`${proto}//${location.host}/api/moss-live/ws?sid=${this.sid}`);
      this.ws.binaryType = 'arraybuffer';
      this.ws.onopen = () => ok();
      this.ws.onerror = () => fail(new Error('代理连接失败'));
      this.ws.onmessage = (e) => this.handleMessage(e.data);
      this.ws.onclose = () => this.teardown('ws_closed');
    });
    // 空闲保活（官方 ping：静音会话也可能被空连接回收，前端每 10s 一次）
    this.pingTimer = window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ action: 'ping', timestamp: Date.now() }));
      }
    }, 10_000);
    // 4. 采集：worklet 或 ScriptProcessor → WS 二进制
    const src = this.ctx.createMediaStreamSource(this.stream);
    if (this.hasWorklet) {
      this.node = new AudioWorkletNode(this.ctx, 'moss-capture');
      this.node.port.onmessage = (e: MessageEvent) => {
        if (this.ws?.readyState === WebSocket.OPEN && this.micOn) {
          this.ws.send(e.data); // ArrayBuffer（上行 PCM16 16k）
        }
      };
      src.connect(this.node);
      this.playNode = new AudioWorkletNode(this.ctx, 'moss-play');
      this.playNode.connect(this.ctx.destination);
    } else {
      // 降级：ScriptProcessorNode（旧 WebView 兼容，主线程处理，性能略差但可用）
      const ctx = this.ctx;
      this.node = ctx.createScriptProcessor(2048, 1, 1);
      this.node.onaudioprocess = (e: any) => {
        if (!this.micOn) return;
        const ch = e.inputBuffer.getChannelData(0);
        this.pushMicChunk(ch);
      };
      src.connect(this.node);
      this.node.connect(ctx.destination); // SP 必须连 destination 才跑（静音串过）
      this.playNode = ctx.createScriptProcessor(2048, 1, 1);
      this.playNode.onaudioprocess = (e: any) => {
        const out = e.outputBuffer.getChannelData(0);
        let i = 0;
        while (i < out.length && this.spPlayQueue.length) {
          const blk = this.spPlayQueue[0];
          const take = Math.min(blk.length - this.spPlayOff, out.length - i);
          for (let k = 0; k < take; k++) out[i + k] = blk[this.spPlayOff + k] / 32768;
          i += take; this.spPlayOff += take; this.spPlaySamples -= take;
          if (this.spPlayOff >= blk.length) { this.spPlayQueue.shift(); this.spPlayOff = 0; }
        }
        if (i < out.length) out.fill(0, i);
        // 播放缓冲上限 2s（防弱网堆积）
        if (this.spPlaySamples > ctx.sampleRate * 2) {
          while (this.spPlayQueue.length && this.spPlaySamples > ctx.sampleRate) {
            this.spPlaySamples -= this.spPlayQueue.shift()!.length;
          }
        }
      };
      this.playNode.connect(ctx.destination);
    }
    this.ev.onState?.('live');
    this.startLevelMonitor();
  }

  /** 上游 JSON 事件解释（协议名对齐 MOSS /v1/realtime） */
  private handleMessage(data: ArrayBuffer | string) {
    if (typeof data !== 'string') {
      // 下行音频 PCM16 48k → 播放（worklet 或降级队列）
      if (this.hasWorklet) {
        this.playNode?.port.postMessage(data, [data]);
      } else {
        this.spPlayQueue.push(new Int16Array(data));
        this.spPlaySamples += (data.byteLength / 2) | 0;
      }
      return;
    }
    let evt: any;
    try { evt = JSON.parse(data); } catch { return; }
    const a = evt.action ?? evt.type ?? '';
    if (a === 'input.transcript.updated' || a === 'input.transcript.done') {
      this.ev.onTranscript?.('user', evt.data?.text ?? '', a === 'input.transcript.done');
    } else if (a === 'output.transcript.updated' || a === 'output.transcript.done') {
      this.ev.onTranscript?.('ai', evt.data?.text ?? '', a === 'output.transcript.done');
    } else if (a === 'response.audio.started') {
      this.ev.onState?.('live');
    } else if (a === 'session.closed') {
      this.teardown('session_closed');
    } else if (a === 'error') {
      this.ev.onError?.(evt.data?.error ?? 'unknown');
    }
  }

  /** 麦克风开关（上行停止发送即可，采集管道保持） */
  setMic(on: boolean) { this.micOn = on; }

  /** ScriptProcessor 降级路径：线性插值重采样到 16k PCM16，按 320 样本（20ms）发帧 */
  private pushMicChunk(ch: Float32Array) {
    const ratio = (this.ctx?.sampleRate ?? 48000) / 16000;
    if (this.micTail) {
      // 与上块尾部拼接（读指针可能跨界）
      const merged = new Float32Array(this.micTail.length + ch.length);
      merged.set(this.micTail); merged.set(ch, this.micTail.length);
      this.consumeMic(merged, ratio);
    } else {
      this.consumeMic(ch, ratio);
    }
  }
  private consumeMic(ch: Float32Array, ratio: number) {
    const out: number[] = [];
    let pos = this.micPos;
    while (pos + 1 < ch.length) {
      const i = Math.floor(pos), frac = pos - i;
      out.push(ch[i] * (1 - frac) + ch[i + 1] * frac);
      pos += ratio;
      if (out.length >= 320) { this.sendMicFrame(out.splice(0, 320)); }
    }
    if (out.length) this.sendMicFrame(out);
    this.micTail = ch.slice(Math.floor(pos)); this.micPos = pos - Math.floor(pos);
  }
  private sendMicFrame(arr: number[]) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const pcm = new Int16Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      const v = Math.max(-1, Math.min(1, arr[i]));
      pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    this.ws.send(pcm.buffer);
  }

  /** 侧边音量监视（发 UI 波形用，纯本地，不上传） */
  private startLevelMonitor() {
    if (!this.stream || !this.ctx) return;
    const an = this.ctx.createAnalyser();
    an.fftSize = 256;
    this.ctx.createMediaStreamSource(this.stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    this.levelTimer = window.setInterval(() => {
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
      this.ev.onLevel?.(Math.min(1, peak / 100));
    }, 120);
  }

  /** 挂断：停表省积分（REST close 让服务端发 session.close） */
  async hangup() {
    if (this.closed) return;
    this.closed = true;
    try { await fetch('/api/moss-live/session/close', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: this.sid }),
    }); } catch { /* 服务端兜底：断连也会清 */ }
    this.teardown('hangup');
  }

  private teardown(reason: string) {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    if (this.levelTimer) { clearInterval(this.levelTimer); this.levelTimer = null; }
    try { this.node?.disconnect(); } catch { /* */ }
    try { this.playNode?.disconnect(); } catch { /* */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.ctx?.close(); } catch { /* */ }
    if (this.ws && this.ws.readyState <= 1) try { this.ws.close(); } catch { /* */ }
    this.ws = null; this.ctx = null; this.stream = null;
    this.node = null; this.playNode = null;
    if (!this.closed) { this.closed = true; this.ev.onState?.(reason === 'hangup' ? 'closed' : 'closed'); }
    this.ev.onState?.('closed');
  }
}
