// libspc.js の SPC700 / DSP / OutputChain を使ったAPU。
// libspc.js を apu.js より先に読み込むこと。
// IPLブートROMはSPC700側に内蔵されているので、ポート通信は実機同様にSPCが処理する。

// SNES CPU 1サイクル(約8 master clock, snes.jsのCYCLES_PER_LINE=170基準)あたりのSPCサイクル数
// = (1364/170) * (1.024MHz / 21.477272MHz)
const SPC_CYCLES_PER_CPU_CYCLE = (1364 / 170) * (1024000 / 21477272);

class apu {
    constructor() {
        this.spc = new SPC700(null);
        this.dsp = new DSP(this.spc.ram);
        this.spc.dsp = this.dsp;
        this.out = new OutputChain();
        this.ram = this.spc.ram;
        this.cycles = 0;
        this.budget = 0;

        // 32kHzステレオのリングバッファ (エミュレーション側→AudioContext側)
        this.RB = 32768;
        this.rbL = new Float32Array(this.RB);
        this.rbR = new Float32Array(this.RB);
        this.rbW = 0;
        this.rbR_ = 0;

        this.audioCtx = null;
        this.node = null;
        this.muted = false;
        this._resetResampler();
        this.reset();
    }

    reset() {
        const s = this.spc;
        s.ram.fill(0);
        s.A = s.X = s.Y = 0;
        s.SP = 0;
        s.PC = 0xffc0;                  // IPLブートROMから開始
        s.setPSW(0);
        s.ioIn.fill(0);
        s.ioOut.fill(0);
        s.timerEnable.fill(0);
        s.timerTarget.fill(0);
        s.timerCounter.fill(0);
        s.timerOut.fill(0);
        s._tAccum.fill(0);
        s.romEnable = true;
        s.halted = false;
        s.cycles = 0;
        this.dsp.reset();
        this.out.reset();
        this.cycles = 0;
        this.budget = 0;
        this.rbW = this.rbR_ = 0;
        this._resetResampler();
    }

    // ---- S-CPUからのポートアクセス ($2140-$2143) ---------------------------
    read(port) {
        return this.spc.ioOut[port & 0x03];
    }

    write(port, value) {
        this.spc.ioIn[port & 0x03] = value & 0xff;
    }

    // ---- 時間を進める (引数はS-CPUサイクル) --------------------------------
    step(cpuCycles) {
        this.cycles += cpuCycles;
        this.budget += cpuCycles * SPC_CYCLES_PER_CPU_CYCLE;
        const spc = this.spc, dsp = this.dsp;
        while (this.budget > 0) {
            const n = spc.step();
            this.budget -= n;
            dsp.run(n);
            while (dsp.popRaw()) this._pushSample(dsp.rawL, dsp.rawR);
        }
    }

    _pushSample(rawL, rawR) {
        const [l, r] = this.out.process(rawL, rawR);
        const w = this.rbW & (this.RB - 1);
        this.rbL[w] = l;
        this.rbR[w] = r;
        this.rbW++;
        // 消費が止まっている(一時停止・未起動)間にあふれた分は古い方を捨てる
        if (this.rbW - this.rbR_ > this.RB - 64) this.rbR_ = this.rbW - 4096;
    }

    // ---- オーディオ出力 ------------------------------------------------------
    // ユーザー操作(ROM選択やボタン)の中で呼ぶこと
    startAudio() {
        if (!this.audioCtx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            this.audioCtx = new AC();
            this.node = this.audioCtx.createScriptProcessor(2048, 0, 2);
            this.node.onaudioprocess = (e) => this._process(e);
            this.node.connect(this.audioCtx.destination);
            this._resetResampler();
        }
        if (this.audioCtx.state === 'suspended') this.audioCtx.resume();
    }

    stopAudio() {
        if (!this.audioCtx) return;
        try { this.node.disconnect(); } catch (e) {}
        this.node.onaudioprocess = null;
        this.audioCtx.close();
        this.audioCtx = null;
        this.node = null;
    }

    setMuted(m) { this.muted = m; }

    _resetResampler() {
        this.srcPos = 0;
        this.hL = new Float64Array(4);
        this.hR = new Float64Array(4);
    }

    _pull() {
        // バッファが空なら直前の値を減衰させて無音へ (プチノイズ抑制)
        let l, r;
        if (this.rbR_ < this.rbW) {
            const i = this.rbR_ & (this.RB - 1);
            l = this.rbL[i]; r = this.rbR[i];
            this.rbR_++;
        } else {
            l = this.hL[3] * 0.995; r = this.hR[3] * 0.995;
        }
        const hL = this.hL, hR = this.hR;
        hL[0] = hL[1]; hL[1] = hL[2]; hL[2] = hL[3]; hL[3] = l;
        hR[0] = hR[1]; hR[1] = hR[2]; hR[2] = hR[3]; hR[3] = r;
    }

    _process(e) {
        const outL = e.outputBuffer.getChannelData(0);
        const outR = e.outputBuffer.getChannelData(1);
        const base = 32000 / this.audioCtx.sampleRate;

        // バッファ残量が目標(約75ms)からずれたら、変換比を±2%まで微調整して
        // エミュレータと実音声クロックのずれ(ドリフト)を吸収する
        const target = 2400;
        const fill = this.rbW - this.rbR_;
        const err = Math.max(-1, Math.min(1, (fill - target) / target));
        const ratio = base * (1 + 0.02 * err);

        const cubic = SPCPlayer._cubic;
        const hL = this.hL, hR = this.hR;
        for (let i = 0; i < outL.length; i++) {
            while (this.srcPos >= 1) { this._pull(); this.srcPos -= 1; }
            if (this.muted) { outL[i] = outR[i] = 0; }
            else {
                outL[i] = cubic(hL[0], hL[1], hL[2], hL[3], this.srcPos);
                outR[i] = cubic(hR[0], hR[1], hR[2], hR[3], this.srcPos);
            }
            this.srcPos += ratio;
        }
    }
}