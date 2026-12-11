// 1ライン = 1364 master clock。CPUの平均1サイクル ≒ 8 master clock(低速ROM/IOが大半)として換算
const CYCLES_PER_LINE = 170;
const DOTS_PER_LINE = 340;

class snes {
    constructor(romBuffer) {
        this.bus = new bus();
        this.cpu = new cpu(this.bus);
        this.ppu = new ppu();
        this.apu = new apu();
        this.dma = new dma(this.bus);
        this.joypad = new joypad();
        this.cart = new cart(romBuffer);

        this.bus.connect({
            cart: this.cart, ppu: this.ppu, apu: this.apu,
            dma: this.dma, joypad: this.joypad
        });

        this.masterCycles = 0;
        this.lineCarry = 0;
    }

    reset() {
        this.masterCycles = 0;
        this.lineCarry = 0;
        this.cart.reset();
        this.ppu.reset();
        this.apu.reset();
        this.dma.reset();
        this.joypad.reset();
        this.bus.reset();
        this.cpu.reset();
    }

    stepFrame() {
        let frameComplete = false;
        while (!frameComplete) frameComplete = this.stepScanline();
        return this.ppu.frameBuffer;
    }

    stepScanline() {
        const ppu = this.ppu, bus = this.bus;

        // フレーム先頭: VBlank終了、HDMA初期化
        if (ppu.scanline === 0) {
            bus.onVblankEnd();
            this.dma.initHdma();
        }

        // 前ラインの超過分を持ち越す (命令単位の誤差を蓄積させない)
        let lineCycles = this.lineCarry;
        let prevDot = -1;
        ppu.hDot = 0;

        while (lineCycles < CYCLES_PER_LINE) {
            let delta;
            if (this.dma.isActive) {
                delta = this.dma.step();
            } else {
                const prev = this.cpu.cycles;
                this.cpu.step();
                delta = this.cpu.cycles - prev;
                if (delta <= 0) delta = 1;
            }
            
            
            lineCycles += delta;
            this.apu.step(delta);
            this.cart.step(delta); 
            const dot = Math.min(DOTS_PER_LINE - 1, Math.floor((lineCycles / CYCLES_PER_LINE) * DOTS_PER_LINE));
            ppu.hDot = dot;
            bus.checkIrq(ppu.scanline, prevDot, dot);
            prevDot = dot;

            if (bus.nmiLate) {
                bus.nmiLate = false;
                this.cpu.nmi();
            }
            if (!this.dma.isActive && (bus.pollIrq() || this.cart.pollIrq())) {
                this.cpu.irq();
            }
        }
        this.lineCarry = lineCycles - CYCLES_PER_LINE;

        // H-Blank: 可視ライン(1〜224)直前に相当するHDMA転送
        if (ppu.scanline >= 1 && ppu.scanline <= 224) {
            this.dma.stepHdma();
        }

        const frameDone = ppu.stepScanline();

        if (ppu.nmiPending) {
            ppu.nmiPending = false;
            bus.onVblankStart();
            if (bus.nmiEnabled) this.cpu.nmi();
            if (bus.autoJoypadEnabled) this.joypad.autoRead();
        }

        return frameDone;
    }
}