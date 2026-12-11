class bus {
    constructor() {
        this.wram = new Uint8Array(0x20000);
        this.cart = null;
        this.ppu = null;
        this.apu = null;
        this.dma = null;
        this.joypad = null;
        this.mdr = 0x00;
        this.wmadd = 0x000000;

        this.nmitimen = 0x00;   // $4200
        this.rdnmi = 0x02;      // $4210
        this.timeup = 0x00;     // $4211
        this.hvbjoy = 0x00;
        this.wrmpya = 0xff;     // $4202
        this.wrmpyb = 0xff;     // $4203
        this.wrdiv = 0xffff;    // $4204-$4205
        this.wrdivb = 0xff;     // $4206
        this.rddiv = 0x0000;    // $4214-$4215
        this.rdmpy = 0x0000;    // $4216-$4217
        this.htime = 0x01ff;    // $4207-$4208
        this.vtime = 0x01ff;    // $4209-$420A
        this.nmiLate = false;   // VBlank中に$4200でNMIを有効化した時の即時NMI要求
    }

    connect({ cart, ppu, apu, dma, joypad }) {
        this.cart = cart;
        this.ppu = ppu;
        this.apu = apu;
        this.dma = dma;
        this.joypad = joypad;
    }

    reset() {
        this.wram.fill(0);
        this.mdr = 0x00;
        this.wmadd = 0;
        this.nmitimen = 0x00;
        this.rdnmi = 0x02; // CPUリビジョン番号2
        this.timeup = 0x00;
        this.hvbjoy = 0x00;
        this.htime = 0x01ff;
        this.vtime = 0x01ff;
        this.nmiLate = false;
    }

    get nmiEnabled() { return (this.nmitimen & 0x80) !== 0; }
    get autoJoypadEnabled() { return (this.nmitimen & 0x01) !== 0; }

    onVblankStart() { this.rdnmi |= 0x80; }
    onVblankEnd()   { this.rdnmi &= ~0x80; }

    /**
     * IRQ判定。prevDot→dot の区間にHカウンタ一致が含まれるかで発火させる。
     * prevDot=-1 はライン先頭を意味する。
     */
    checkIrq(scanline, prevDot, dot) {
        const mode = (this.nmitimen >> 4) & 0x03; // 0:OFF 1:H 2:V 3:HV
        if (mode === 0) return;
        const hHit = this.htime > prevDot && this.htime <= dot;
        const vHit = scanline === this.vtime;
        let hit = false;
        if (mode === 1) hit = hHit;
        else if (mode === 2) hit = vHit && prevDot < 0;
        else hit = vHit && hHit;
        if (hit) this.timeup |= 0x80;
    }

    // IRQ線はレベル信号: $4211を読むまでアサートされ続ける (Iフラグでマスクされても失われない)
    pollIrq() {
        return (this.timeup & 0x80) !== 0;
    }

    read(addr) {
        const bank = (addr >>> 16) & 0xff;
        const offset = addr & 0xffff;
        let value = undefined;
        if (bank === 0x7e || bank === 0x7f) {
            value = this.wram[((bank & 0x01) << 16) | offset];
        } else if ((bank & 0x7f) <= 0x3f) {
            if (offset <= 0x1fff) {
                value = this.wram[offset];
            } else if (offset >= 0x2100 && offset <= 0x21ff) {
                value = this.readBbus(offset & 0xff);
            } else if (offset >= 0x4000 && offset <= 0x43ff) {
                value = this.readCpuIo(offset);
            }
            
        }

        

        if (value === undefined && this.cart) {
            value = this.cart.read(bank, offset, this.mdr);
        }

        if (value !== undefined) this.mdr = value & 0xff;
        return this.mdr;
    }

    write(addr, value) {
        value &= 0xff;
        this.mdr = value;

        const bank = (addr >>> 16) & 0xff;
        const offset = addr & 0xffff;

        if (bank === 0x7e || bank === 0x7f) {
            this.wram[((bank & 0x01) << 16) | offset] = value;
            return;
        }

        if ((bank & 0x7f) <= 0x3f) {
            if (offset <= 0x1fff) { this.wram[offset] = value; return; }
            if (offset >= 0x2100 && offset <= 0x21ff) { this.writeBbus(offset & 0xff, value); return; }
            if (offset >= 0x4000 && offset <= 0x43ff) { this.writeCpuIo(offset, value); return; }
        }

        if (this.cart) this.cart.write(bank, offset, value);
    }

    readBbus(reg) {
        if (reg === 0x80) {
            const val = this.wram[this.wmadd];
            this.wmadd = (this.wmadd + 1) & 0x1ffff;
            return val;
        }
        if (reg <= 0x3f) return this.ppu ? this.ppu.read(reg) : undefined;
        if (reg >= 0x40 && reg <= 0x7f) return this.apu ? this.apu.read(reg & 0x03) : undefined;
        return undefined;
    }

    writeBbus(reg, value) {
        if (reg <= 0x3f) { if (this.ppu) this.ppu.write(reg, value); }
        else if (reg >= 0x40 && reg <= 0x7f) { if (this.apu) this.apu.write(reg & 0x03, value); }
        else if (reg === 0x80) {
            this.wram[this.wmadd] = value;
            this.wmadd = (this.wmadd + 1) & 0x1ffff;
        } else if (reg === 0x81) {
            this.wmadd = (this.wmadd & 0x1ff00) | value;
        } else if (reg === 0x82) {
            this.wmadd = (this.wmadd & 0x100ff) | (value << 8);
        } else if (reg === 0x83) {
            this.wmadd = (this.wmadd & 0x0ffff) | ((value & 0x01) << 16);
        }
    }

    readCpuIo(offset) {
        if (offset >= 0x4300 && offset <= 0x437f && this.dma) {
            return this.dma.read(offset);
        }

        switch (offset) {
            case 0x4016: { // bit0=データ, 上位はオープンバス
                const bit = this.joypad ? this.joypad.readSerial(0) : 0;
                return (this.mdr & 0xfc) | bit;
            }
            case 0x4017: { // bit2-4は常に1
                const bit = this.joypad ? this.joypad.readSerial(1) : 0;
                return (this.mdr & 0xe0) | 0x1c | bit;
            }
            case 0x4210: { // RDNMI (読み出しでbit7クリア)
                const val = (this.rdnmi & 0x8f) | (this.mdr & 0x70);
                this.rdnmi &= ~0x80;
                return val;
            }
            case 0x4211: { // TIMEUP (読み出しでbit7クリア)
                const val = (this.timeup & 0x80) | (this.mdr & 0x7f);
                this.timeup &= ~0x80;
                return val;
            }
            case 0x4212: { // HVBJOY: bit7=VBlank bit6=HBlank bit0=自動読み取り中
                const vblank = (this.ppu && this.ppu.inVblank) ? 0x80 : 0x00;
                const dot = this.ppu ? this.ppu.hDot : 0;
                const hblank = (dot >= 274 || dot < 1) ? 0x40 : 0x00;
                const busy = (this.autoJoypadEnabled && this.ppu && this.ppu.inVblank && this.ppu.scanline < 228) ? 0x01 : 0x00;
                return vblank | hblank | busy | (this.mdr & 0x3e);
            }
            case 0x4214: return this.rddiv & 0xff;
            case 0x4215: return (this.rddiv >> 8) & 0xff;
            case 0x4216: return this.rdmpy & 0xff;
            case 0x4217: return (this.rdmpy >> 8) & 0xff;
            case 0x4218: case 0x4219: case 0x421a: case 0x421b:
                return this.joypad ? this.joypad.readAuto(offset - 0x4218) : 0;
            default:
                return undefined;
        }
    }

    writeCpuIo(offset, value) {
        if (offset >= 0x4300 && offset <= 0x437f && this.dma) {
            this.dma.write(offset, value);
            return;
        }

        switch (offset) {
            case 0x4016:
                if (this.joypad) this.joypad.writeStrobe(value);
                break;
            case 0x4200: {
                const old = this.nmitimen;
                this.nmitimen = value;
                // IRQ無効化でIRQフラグをクリア
                if (((value >> 4) & 0x03) === 0) this.timeup &= ~0x80;
                // VBlank中(フラグ残存)にNMIを0→1にすると即NMI
                if (!(old & 0x80) && (value & 0x80) && (this.rdnmi & 0x80)) this.nmiLate = true;
                break;
            }
            case 0x4202: this.wrmpya = value; break;
            case 0x4203:
                this.wrmpyb = value;
                this.rdmpy = (this.wrmpya * this.wrmpyb) & 0xffff;
                this.rddiv = this.wrmpyb; // 実機では乗算時にRDDIVへ乗数が入る
                break;
            case 0x4204: this.wrdiv = (this.wrdiv & 0xff00) | value; break;
            case 0x4205: this.wrdiv = (this.wrdiv & 0x00ff) | (value << 8); break;
            case 0x4206:
                this.wrdivb = value;
                if (value === 0) {
                    this.rddiv = 0xffff;
                    this.rdmpy = this.wrdiv;
                } else {
                    this.rddiv = Math.floor(this.wrdiv / value) & 0xffff;
                    this.rdmpy = (this.wrdiv % value) & 0xffff;
                }
                break;
            case 0x4207: this.htime = (this.htime & 0x0100) | value; break;
            case 0x4208: this.htime = (this.htime & 0x00ff) | ((value & 0x01) << 8); break;
            case 0x4209: this.vtime = (this.vtime & 0x0100) | value; break;
            case 0x420a: this.vtime = (this.vtime & 0x00ff) | ((value & 0x01) << 8); break;
            case 0x420b: if (this.dma) this.dma.triggerDma(value); break;
            case 0x420c: if (this.dma) this.dma.setHdmaEnable(value); break;
        }
    }
}