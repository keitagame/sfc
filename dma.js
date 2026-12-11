class dma {
    constructor(bus) {
        this.bus = bus;
        this.regs = new Uint8Array(0x80);
        this.mdmaen = 0x00;
        this.hdmaen = 0x00;
        this.isActive = false;
        this.cycleDebt = 0; // DMAが占有するCPUサイクルの残り

        // HDMA内部状態 (8ch分)
        this.hdmaActive = new Uint8Array(8);
        this.hdmaDoTransfer = new Uint8Array(8);
    }

    reset() {
        this.regs.fill(0xff);
        this.mdmaen = 0x00;
        this.hdmaen = 0x00;
        this.isActive = false;
        this.cycleDebt = 0;
        this.hdmaActive.fill(0);
        this.hdmaDoTransfer.fill(0);
    }

    read(offset) {
        return this.regs[offset & 0x7f];
    }

    write(offset, value) {
        this.regs[offset & 0x7f] = value & 0xff;
    }

    triggerDma(mask) {
        this.mdmaen = mask & 0xff;
        if (this.mdmaen !== 0) {
            this.isActive = true;
            this.runDma();
        }
    }

    setHdmaEnable(mask) {
        this.hdmaen = mask & 0xff;
    }

    getTransferPattern(mode) {
        const patterns = [
            [0],
            [0, 1],
            [0, 0],
            [0, 0, 1, 1],
            [0, 1, 2, 3],
            [0, 1, 0, 1],
            [0, 0],
            [0, 0, 1, 1]
        ];
        return patterns[mode & 0x07];
    }

    runDma() {
        let chCount = 0;
        let totalBytes = 0;
        for (let ch = 0; ch < 8; ch++) {
            if ((this.mdmaen & (1 << ch)) === 0) continue;

            const base = ch << 4;
            const dmap = this.regs[base + 0x00];
            const bbad = this.regs[base + 0x01];
            let a1t = this.regs[base + 0x02] | (this.regs[base + 0x03] << 8);
            const a1b = this.regs[base + 0x04];
            let das = this.regs[base + 0x05] | (this.regs[base + 0x06] << 8);
            if (das === 0) das = 0x10000;
            chCount++;
            totalBytes += das;

            const stepMode = (dmap >> 3) & 0x03;
            const toCpu = (dmap & 0x80) !== 0;
            const pat = this.getTransferPattern(dmap);

            for (let i = 0; i < das; i++) {
                const aAddr = (a1b << 16) | a1t;
                const bReg = (bbad + pat[i % pat.length]) & 0xff;

                if (toCpu) {
                    const val = this.bus.readBbus(bReg) ?? 0;
                    this.bus.write(aAddr, val);
                } else {
                    const val = this.bus.read(aAddr);
                    this.bus.writeBbus(bReg, val);
                }

                if (stepMode === 0) a1t = (a1t + 1) & 0xffff;
                else if (stepMode === 2) a1t = (a1t - 1) & 0xffff;
            }

            this.regs[base + 0x02] = a1t & 0xff;
            this.regs[base + 0x03] = (a1t >> 8) & 0xff;
            this.regs[base + 0x05] = 0;
            this.regs[base + 0x06] = 0;
        }

        this.mdmaen = 0x00;
        // 転送は即時実行し、実機相当の所要サイクル(開始8 + ch毎8 + 1バイト8 [master clock])
        // をCPU停止時間として step() で消費させる
        this.cycleDebt = 1 + chCount + totalBytes;
        this.isActive = this.cycleDebt > 0;
    }

    // DMA中に進める時間(サイクル)を返す
    step() {
        const c = Math.min(8, this.cycleDebt);
        this.cycleDebt -= c;
        if (this.cycleDebt <= 0) {
            this.cycleDebt = 0;
            this.isActive = false;
        }
        return c || 1;
    }

    initHdma() {
        this.hdmaActive.fill(0);
        this.hdmaDoTransfer.fill(0);

        for (let ch = 0; ch < 8; ch++) {
            if ((this.hdmaen & (1 << ch)) === 0) continue;

            const base = ch << 4;
            const a1t = this.regs[base + 0x02] | (this.regs[base + 0x03] << 8);
            this.regs[base + 0x08] = a1t & 0xff;        // A2A (テーブル現在アドレス)
            this.regs[base + 0x09] = (a1t >> 8) & 0xff;
            this.regs[base + 0x0a] = 0x00;              // NLTR (残りライン数)
            this.hdmaActive[ch] = 1;
        }
    }

    stepHdma() {
        if (this.hdmaen === 0) return;

        for (let ch = 0; ch < 8; ch++) {
            if ((this.hdmaen & (1 << ch)) === 0 || !this.hdmaActive[ch]) continue;

            const base = ch << 4;
            const dmap = this.regs[base + 0x00];
            const bbad = this.regs[base + 0x01];
            const a1b = this.regs[base + 0x04];
            let a2a = this.regs[base + 0x08] | (this.regs[base + 0x09] << 8);
            let nltr = this.regs[base + 0x0a];
            const isIndirect = (dmap & 0x40) !== 0;
            const pat = this.getTransferPattern(dmap);

            if ((nltr & 0x7f) === 0) {
                nltr = this.bus.read((a1b << 16) | a2a);
                a2a = (a2a + 1) & 0xffff;
                if (nltr === 0) {
                    this.hdmaActive[ch] = 0;
                    continue;
                }
                if (isIndirect) {
                    const dasL = this.bus.read((a1b << 16) | a2a);
                    a2a = (a2a + 1) & 0xffff;
                    const dasH = this.bus.read((a1b << 16) | a2a);
                    a2a = (a2a + 1) & 0xffff;
                    this.regs[base + 0x05] = dasL;
                    this.regs[base + 0x06] = dasH;
                }
                this.hdmaDoTransfer[ch] = 1;
            }

            if (this.hdmaDoTransfer[ch]) {
                const srcBank = isIndirect ? this.regs[base + 0x07] : a1b;
                let srcAddr = isIndirect
                    ? (this.regs[base + 0x05] | (this.regs[base + 0x06] << 8))
                    : a2a;

                for (let i = 0; i < pat.length; i++) {
                    const val = this.bus.read((srcBank << 16) | srcAddr);
                    this.bus.writeBbus((bbad + pat[i]) & 0xff, val);
                    srcAddr = (srcAddr + 1) & 0xffff;
                }

                if (isIndirect) {
                    this.regs[base + 0x05] = srcAddr & 0xff;
                    this.regs[base + 0x06] = (srcAddr >> 8) & 0xff;
                } else {
                    a2a = srcAddr;
                }
            }

            nltr = (nltr & 0x80) | (((nltr & 0x7f) - 1) & 0x7f);
            this.hdmaDoTransfer[ch] = (nltr & 0x80) !== 0 ? 1 : 0;

            this.regs[base + 0x08] = a2a & 0xff;
            this.regs[base + 0x09] = (a2a >> 8) & 0xff;
            this.regs[base + 0x0a] = nltr;
        }
    }
}