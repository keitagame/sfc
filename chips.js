// ============================================================================
// SNES 特殊チップ (Co-processors) エミュレーション - SA-1 完全実装版
// ============================================================================

function createSpecialChip(type, cart) {
    switch (type) {
        case 'sa1':     return new ChipSA1(cart);
        case 'dsp1':    return new ChipDSP1(cart);
        case 'cx4':     return new ChipCX4(cart);
        case 'obc1':    return new ChipOBC1(cart);
        case 'superfx': return new ChipSuperFX(cart);
        default:        return null;
    }
}

// ============================================================================
// SA-1 専用内部バス (SA-1側の 65816 CPU がアクセスするメモリ空間)
// ============================================================================
class SA1Bus {
    constructor(sa1) {
        this.sa1 = sa1;
        this.mdr = 0x00;
    }

    read(addr) {
        const bank = (addr >>> 16) & 0xff;
        const offset = addr & 0xffff;
        const val = this.sa1.readSa1(bank, offset);
        if (val !== undefined) this.mdr = val & 0xff;
        return this.mdr;
    }

    write(addr, value) {
        value &= 0xff;
        this.mdr = value;
        const bank = (addr >>> 16) & 0xff;
        const offset = addr & 0xffff;
        this.sa1.writeSa1(bank, offset, value);
    }
}

// ============================================================================
// SA-1 (Super Accelerator 1) 本体
// ============================================================================
class ChipSA1 {
    constructor(cart) {
        this.cart = cart;
        this.iram = new Uint8Array(0x800);    // 2KB 内部高速RAM
        this.bwram = new Uint8Array(0x40000); // 最大256KB BW-RAM
        this.sram = this.bwram;               // cart.js のセーブ機能と共有
        this.regs = new Uint8Array(0x200);    // $2200-$23FF

        this.sa1Bus = new SA1Bus(this);
        this.cpu = new cpu(this.sa1Bus);      // セカンド 65816 CPU
        this.reset();
    }

    reset() {
        this.iram.fill(0);
        this.regs.fill(0);

        // スーパーバンク初期値 ($C0-$FF -> ROMブロック 0, 1, 2, 3)
        // bit7=1 のとき $00-$3F/$80-$BF のLoROM領域もこのブロックを参照
        this.banks = [0x00, 0x01, 0x02, 0x03];

        // SA-1 CPU 制御状態 ($2200: 起動時は bit5=1 でリセット保持状態)
        this.ccnt = 0x20;
        this.scnt = 0x00;
        this.cie = 0x00;  // SA-1 割り込み許可 ($220A)
        this.cic = 0x00;  // SA-1 割り込みクリア ($220B)
        this.sie = 0x00;  // S-CPU 割り込み許可 ($2201)
        this.sic = 0x00;  // S-CPU 割り込みクリア ($2202)
        this.sfr = 0x00;  // S-CPU 割り込みフラグ ($2300)
        this.cfr = 0x00;  // SA-1 割り込みフラグ ($2301)

        // ベクタオーバーライド ($2203-$2208, $220C-$220F)
        this.crv = 0x0000; // SA-1 Reset Vector
        this.cnv = 0x0000; // SA-1 NMI Vector
        this.civ = 0x0000; // SA-1 IRQ Vector
        this.snv = 0x0000; // S-CPU NMI Vector
        this.siv = 0x0000; // S-CPU IRQ Vector

        // メモリ保護・ウィンドウ
        this.bmaps = 0x00; // S-CPU側 BW-RAM バンク ($2224)
        this.bmap = 0x00;  // SA-1側 BW-RAM バンク ($2225)
        this.sbwe = 0x00;  // S-CPU BW-RAM 書き込み許可 ($2226)
        this.cbwe = 0x00;  // SA-1 BW-RAM 書き込み許可 ($2227)
        this.siwp = 0x00;  // S-CPU I-RAM 書き込み保護 ($2229)
        this.ciwp = 0xff;  // SA-1 I-RAM 書き込み保護 ($222A)

        // DMA 状態 ($2230-$223F)
        this.dcnt = 0x00;
        this.cdma = 0x00;
        this.sda = 0x000000;
        this.dda = 0x000000;
        this.dtc = 0x0000;
        this.bbf = 0x00;
        this.brf = new Uint8Array(16);

        // 算術演算ユニット ($2250-$2254)
        this.mathMode = 0;
        this.ma = 0;
        this.mb = 0;
        this.mr = 0n;
        this.overflow = 0;

        // 可変長ビット読み出し VBR ($2258-$225B)
        this.vbd = 0x00;
        this.vda = 0x000000;
        this.vbit = 0;

        // 内部タイマ
        this.hcnt = 0;
        this.vcnt = 0;
        this.cycleAcc = 0;

        this.cpu.reset();
    }

    // ------------------------------------------------------------------------
    // ROM アドレス解決 (スーパーバンク対応)
    // ------------------------------------------------------------------------
    readRomLinear(lin) {
        const len = this.cart.rom.length;
        if (len === 0) return 0xff;
        return this.cart.rom[lin % len];
    }

    readMappedRom(bank, addr) {
        const b = bank & 0x7f;
        // LoROM 領域 ($00-$3F / $80-$BF の $8000-$FFFF)
        if (b <= 0x3f && addr >= 0x8000) {
            const slot = (bank & 0x80) ? ((b >= 0x20) ? 3 : 2) : ((b >= 0x20) ? 1 : 0);
            const reg = this.banks[slot];
            const blk = (reg & 0x80) ? (reg & 0x07) : slot;
            const lin = (blk << 20) | ((b & 0x1f) << 15) | (addr & 0x7fff);
            return this.readRomLinear(lin);
        }
        // HiROM スーパーバンク領域 ($C0-$FF)
        if (bank >= 0xc0) {
            const slot = (bank - 0xc0) >> 4;
            const blk = this.banks[slot] & 0x07;
            const lin = (blk << 20) | ((bank & 0x0f) << 16) | addr;
            return this.readRomLinear(lin);
        }
        return undefined;
    }

    // ------------------------------------------------------------------------
    // メインCPU (S-CPU) からの読み書き
    // ------------------------------------------------------------------------
    read(bank, addr) {
        const b = bank & 0x7f;

        // ベクタオーバーライド ($00:FFEA-$FFEF)
        if (bank === 0x00 && addr >= 0xffea && addr <= 0xffef) {
            if ((this.scnt & 0x10) && (addr === 0xffea || addr === 0xffeb)) {
                return (addr === 0xffea) ? (this.snv & 0xff) : ((this.snv >> 8) & 0xff);
            }
            if ((this.scnt & 0x40) && (addr === 0xffee || addr === 0xffef)) {
                return (addr === 0xffee) ? (this.siv & 0xff) : ((this.siv >> 8) & 0xff);
            }
        }

        if (b <= 0x3f) {
            // SA-1 ステータス / 演算結果レジスタ ($2300-$23FF)
            if (addr >= 0x2300 && addr <= 0x23ff) {
                return this.readReg(addr);
            }
            // I-RAM ($3000-$37FF)
            if (addr >= 0x3000 && addr <= 0x37ff) {
                return this.iram[addr & 0x07ff];
            }
            // BW-RAM ウィンドウ ($6000-$7FFF)
            if (addr >= 0x6000 && addr <= 0x7fff) {
                const lin = ((this.bmaps & 0x1f) << 13) | (addr & 0x1fff);
                return this.bwram[lin & 0x3ffff];
            }
        }

        // BW-RAM リニア領域 ($40-$4F)
        if (bank >= 0x40 && bank <= 0x4f) {
            const lin = ((bank - 0x40) << 16) | addr;
            return this.bwram[lin & 0x3ffff];
        }

        // ROM 領域
        const romVal = this.readMappedRom(bank, addr);
        if (romVal !== undefined) return romVal;

        return undefined;
    }

    write(bank, addr, val) {
        const b = bank & 0x7f;
        val &= 0xff;

        if (b <= 0x3f) {
            // SA-1 制御レジスタ ($2200-$22FF)
            if (addr >= 0x2200 && addr <= 0x22ff) {
                this.writeReg(addr, val, false);
                return true;
            }
            // I-RAM ($3000-$37FF)
            if (addr >= 0x3000 && addr <= 0x37ff) {
                const block = (addr >> 8) & 0x07;
                if (this.siwp & (1 << block)) {
                    this.iram[addr & 0x07ff] = val;
                }
                return true;
            }
            // BW-RAM ウィンドウ ($6000-$7FFF)
            if (addr >= 0x6000 && addr <= 0x7fff) {
                const lin = ((this.bmaps & 0x1f) << 13) | (addr & 0x1fff);
                this.bwram[lin & 0x3ffff] = val;
                this.cart.sramDirty = true;
                return true;
            }
        }

        // BW-RAM リニア領域 ($40-$4F)
        if (bank >= 0x40 && bank <= 0x4f) {
            const lin = ((bank - 0x40) << 16) | addr;
            this.bwram[lin & 0x3ffff] = val;
            this.cart.sramDirty = true;
            return true;
        }

        return false;
    }

    // ------------------------------------------------------------------------
    // SA-1 側 65816 CPU からの読み書き
    // ------------------------------------------------------------------------
    readSa1(bank, addr) {
        const b = bank & 0x7f;

        if (b <= 0x3f) {
            // I-RAM は $0000-$07FF と $3000-$37FF の両方にマップされる
            if (addr <= 0x07ff || (addr >= 0x3000 && addr <= 0x37ff)) {
                return this.iram[addr & 0x07ff];
            }
            // レジスタ ($2200-$23FF)
            if (addr >= 0x2200 && addr <= 0x23ff) {
                return this.readReg(addr);
            }
            // BW-RAM ウィンドウ ($6000-$7FFF)
            if (addr >= 0x6000 && addr <= 0x7fff) {
                if (this.bmap & 0x80) {
                    // 2bpp ビットマップモード
                    const lin = ((this.bmap & 0x7f) << 13) | (addr & 0x1fff);
                    const byte = this.bwram[(lin >> 2) & 0x3ffff];
                    return (byte >> ((lin & 3) * 2)) & 0x03;
                }
                const lin = ((this.bmap & 0x1f) << 13) | (addr & 0x1fff);
                return this.bwram[lin & 0x3ffff];
            }
        }

        // BW-RAM リニア ($40-$4F) / ビットマップ ($60-$6F)
        if (bank >= 0x40 && bank <= 0x4f) {
            return this.bwram[(((bank - 0x40) << 16) | addr) & 0x3ffff];
        }
        if (bank >= 0x60 && bank <= 0x6f) {
            const lin = ((bank - 0x60) << 16) | addr;
            if (this.bbf & 0x80) {
                // 2bpp モード
                return (this.bwram[(lin >> 2) & 0x3ffff] >> ((lin & 3) * 2)) & 0x03;
            } else {
                // 4bpp モード
                return (this.bwram[(lin >> 1) & 0x3ffff] >> ((lin & 1) * 4)) & 0x0f;
            }
        }

        return this.readMappedRom(bank, addr);
    }

    writeSa1(bank, addr, val) {
        const b = bank & 0x7f;
        val &= 0xff;

        if (b <= 0x3f) {
            if (addr <= 0x07ff || (addr >= 0x3000 && addr <= 0x37ff)) {
                const block = (addr >> 8) & 0x07;
                if (this.ciwp & (1 << block)) {
                    this.iram[addr & 0x07ff] = val;
                }
                return;
            }
            if (addr >= 0x2200 && addr <= 0x23ff) {
                this.writeReg(addr, val, true);
                return;
            }
            if (addr >= 0x6000 && addr <= 0x7fff) {
                if (this.bmap & 0x80) {
                    const lin = ((this.bmap & 0x7f) << 13) | (addr & 0x1fff);
                    const idx = (lin >> 2) & 0x3ffff;
                    const sh = (lin & 3) * 2;
                    this.bwram[idx] = (this.bwram[idx] & ~(0x03 << sh)) | ((val & 0x03) << sh);
                } else {
                    const lin = ((this.bmap & 0x1f) << 13) | (addr & 0x1fff);
                    this.bwram[lin & 0x3ffff] = val;
                }
                this.cart.sramDirty = true;
                return;
            }
        }

        if (bank >= 0x40 && bank <= 0x4f) {
            this.bwram[(((bank - 0x40) << 16) | addr) & 0x3ffff] = val;
            this.cart.sramDirty = true;
            return;
        }
        if (bank >= 0x60 && bank <= 0x6f) {
            const lin = ((bank - 0x60) << 16) | addr;
            if (this.bbf & 0x80) {
                const idx = (lin >> 2) & 0x3ffff;
                const sh = (lin & 3) * 2;
                this.bwram[idx] = (this.bwram[idx] & ~(0x03 << sh)) | ((val & 0x03) << sh);
            } else {
                const idx = (lin >> 1) & 0x3ffff;
                const sh = (lin & 1) * 4;
                this.bwram[idx] = (this.bwram[idx] & ~(0x0f << sh)) | ((val & 0x0f) << sh);
            }
            this.cart.sramDirty = true;
        }
    }

    // ------------------------------------------------------------------------
    // レジスタ読み書き ($2200-$23FF)
    // ------------------------------------------------------------------------
    readReg(addr) {
        switch (addr) {
            case 0x2300: // SFR (S-CPU Flag Read)
                return (this.sfr & 0xf0) | (this.scnt & 0x0f);
            case 0x2301: // CFR (SA-1 Flag Read)
                return (this.cfr & 0xf0) | (this.ccnt & 0x0f);
            case 0x2302: return this.hcnt & 0xff;
            case 0x2303: return (this.hcnt >> 8) & 0x01;
            case 0x2304: return this.vcnt & 0xff;
            case 0x2305: return (this.vcnt >> 8) & 0x01;

            // 40bit 算術演算結果 ($2306-$230A) & オーバーフロー ($230B)
            case 0x2306: return Number(this.mr & 0xffn);
            case 0x2307: return Number((this.mr >> 8n) & 0xffn);
            case 0x2308: return Number((this.mr >> 16n) & 0xffn);
            case 0x2309: return Number((this.mr >> 24n) & 0xffn);
            case 0x230a: return Number((this.mr >> 32n) & 0xffn);
            case 0x230b: return this.overflow;

            // 可変長ビット読み出しデータ ($230C-$230D)
            case 0x230c: return this.readVbr() & 0xff;
            case 0x230d: {
                const val = (this.readVbr() >> 8) & 0xff;
                // 自動インクリメントモード (VBD bit7=1) のとき、上位バイト読み出しでビットを進める
                if (this.vbd & 0x80) {
                    const len = (this.vbd & 0x0f) || 16;
                    this.advanceVbr(len);
                }
                return val;
            }
            case 0x230e: // バージョンレジスタ
                return 0x01;
            default:
                return this.regs[addr - 0x2200];
        }
    }

    writeReg(addr, val, fromSa1) {
        this.regs[addr - 0x2200] = val;

        switch (addr) {
            case 0x2200: { // CCNT (SA-1 CPU Control)
                const oldReset = (this.ccnt & 0x20) !== 0;
                const newReset = (val & 0x20) !== 0;
                this.ccnt = val;

                // リセット解除 (1 -> 0) で SA-1 CPU 起動
                if (oldReset && !newReset) {
                    this.cpu.e = true;
                    this.cpu.p = 0x34;
                    this.cpu.sp = 0x01ff;
                    this.cpu.dp = 0x0000;
                    this.cpu.dbr = 0x00;
                    this.cpu.pbr = 0x00;
                    this.cpu.waiting = false;
                    this.cpu.pc = this.crv;
                }
                // S-CPU -> SA-1 IRQ要求 (bit7)
                if (val & 0x80) {
                    this.cfr |= 0x80;
                    if (this.cie & 0x80) this.cpu.irq();
                }
                // S-CPU -> SA-1 NMI要求 (bit4)
                if (val & 0x10) {
                    this.cfr |= 0x10;
                    if (this.cie & 0x10) {
                        this.cpu.pc = this.cnv; // NMIベクタへジャンプ前準備
                        this.cpu.nmi();
                        this.cpu.pc = this.cnv;
                    }
                }
                break;
            }
            case 0x2201: // SIE (S-CPU Interrupt Enable)
                this.sie = val;
                break;
            case 0x2202: // SIC (S-CPU Interrupt Clear)
                if (val & 0x80) this.sfr &= ~0x80;
                if (val & 0x20) this.sfr &= ~0x20;
                break;

            // SA-1 ベクタ ($2203-$2208)
            case 0x2203: this.crv = (this.crv & 0xff00) | val; break;
            case 0x2204: this.crv = (this.crv & 0x00ff) | (val << 8); break;
            case 0x2205: this.cnv = (this.cnv & 0xff00) | val; break;
            case 0x2206: this.cnv = (this.cnv & 0x00ff) | (val << 8); break;
            case 0x2207: this.civ = (this.civ & 0xff00) | val; break;
            case 0x2208: this.civ = (this.civ & 0x00ff) | (val << 8); break;

            case 0x2209: // SCNT (S-CPU Control / SA-1 -> S-CPU IRQ)
                this.scnt = val;
                if (val & 0x80) {
                    this.sfr |= 0x80;
                }
                break;
            case 0x220a: // CIE (SA-1 Interrupt Enable)
                this.cie = val;
                break;
            case 0x220b: // CIC (SA-1 Interrupt Clear)
                if (val & 0x80) this.cfr &= ~0x80;
                if (val & 0x40) this.cfr &= ~0x40;
                if (val & 0x20) this.cfr &= ~0x20;
                if (val & 0x10) this.cfr &= ~0x10;
                break;

            // S-CPU ベクタオーバーライド値 ($220C-$220F)
            case 0x220c: this.snv = (this.snv & 0xff00) | val; break;
            case 0x220d: this.snv = (this.snv & 0x00ff) | (val << 8); break;
            case 0x220e: this.siv = (this.siv & 0xff00) | val; break;
            case 0x220f: this.siv = (this.siv & 0x00ff) | (val << 8); break;

            // スーパーバンク切り替え ($2220-$2223)
            case 0x2220: case 0x2221: case 0x2222: case 0x2223:
                this.banks[addr - 0x2220] = val;
                break;

            // BW-RAM / I-RAM 保護・マッピング
            case 0x2224: this.bmaps = val; break;
            case 0x2225: this.bmap = val; break;
            case 0x2226: this.sbwe = val; break;
            case 0x2227: this.cbwe = val; break;
            case 0x2229: this.siwp = val; break;
            case 0x222a: this.ciwp = val; break;

            // DMA 制御 ($2230-$223F)
            case 0x2230:
                this.dcnt = val;
                if ((val & 0x80) === 0) this.cdma = 0; // DMA無効化
                break;
            case 0x2231:
                this.cdma = val;
                if (val & 0x80) this.execCharConvType1();
                break;
            case 0x2232: this.sda = (this.sda & 0xffff00) | val; break;
            case 0x2233: this.sda = (this.sda & 0xff00ff) | (val << 8); break;
            case 0x2234: this.sda = (this.sda & 0x00ffff) | (val << 16); break;
            case 0x2235: this.dda = (this.dda & 0xffff00) | val; break;
            case 0x2236:
                this.dda = (this.dda & 0xff00ff) | (val << 8);
                // 転送先が I-RAM ($00-$07FF) ならここで DMA 開始
                if ((this.dcnt & 0x80) && ((this.dcnt >> 2) & 1) === 0) {
                    this.execNormalDma();
                }
                break;
            case 0x2237:
                this.dda = (this.dda & 0x00ffff) | (val << 16);
                // 転送先が BW-RAM ならここで DMA 開始
                if ((this.dcnt & 0x80) && ((this.dcnt >> 2) & 1) === 1) {
                    this.execNormalDma();
                }
                break;
            case 0x2238: this.dtc = (this.dtc & 0xff00) | val; break;
            case 0x2239: this.dtc = (this.dtc & 0x00ff) | (val << 8); break;
            case 0x223f: this.bbf = val; break;

            // BRF (Bit Map Register File: $2240-$224F)
            case 0x2240: case 0x2241: case 0x2242: case 0x2243:
            case 0x2244: case 0x2245: case 0x2246: case 0x2247:
            case 0x2248: case 0x2249: case 0x224a: case 0x224b:
            case 0x224c: case 0x224d: case 0x224e: case 0x224f:
                this.brf[addr - 0x2240] = val;
                if ((addr === 0x2247 || addr === 0x224f) && (this.dcnt & 0x80) && (this.dcnt & 0x20)) {
                    this.execCharConvType2(addr === 0x224f ? 8 : 0);
                }
                break;

            // 算術演算ユニット ($2250-$2254)
            case 0x2250:
                this.mathMode = val & 0x03;
                if (this.mathMode === 2) {
                    this.mr = 0n;
                    this.overflow = 0;
                }
                break;
            case 0x2251: this.ma = (this.ma & 0xff00) | val; break;
            case 0x2252: this.ma = (this.ma & 0x00ff) | (val << 8); break;
            case 0x2253: this.mb = (this.mb & 0xff00) | val; break;
            case 0x2254:
                this.mb = (this.mb & 0x00ff) | (val << 8);
                this.execMath();
                break;

            // 可変長ビット読み出し VBR ($2258-$225B)
            case 0x2258:
                this.vbd = val;
                if ((val & 0x80) === 0) {
                    // 固定モード: 書き込み自体でビットシフト実行
                    const len = (val & 0x0f) || 16;
                    this.advanceVbr(len);
                }
                break;
            case 0x2259: this.vda = (this.vda & 0xffff00) | val; break;
            case 0x225a: this.vda = (this.vda & 0xff00ff) | (val << 8); break;
            case 0x225b:
                this.vda = (this.vda & 0x00ffff) | (val << 16);
                this.vbit = 0;
                break;
        }
    }

    // ------------------------------------------------------------------------
    // 40bit 乗算・除算・積和演算
    // ------------------------------------------------------------------------
    execMath() {
        const sA = BigInt((this.ma << 16) >> 16);
        const sB = BigInt((this.mb << 16) >> 16);

        if (this.mathMode === 0) {
            // 符号付き 16bit x 16bit 乗算
            this.mr = (sA * sB) & 0xffffffffffn;
        } else if (this.mathMode === 1) {
            // 符号付き 16bit / 符号なし 16bit 除算
            const uB = BigInt(this.mb & 0xffff);
            if (uB === 0n) {
                this.mr = 0n;
            } else {
                const q = (sA / uB) & 0xffffn;
                const r = (sA % uB) & 0xffffn;
                this.mr = q | (r << 16n);
            }
            this.ma = 0;
            this.mb = 0;
        } else if (this.mathMode === 2) {
            // 40bit 積和演算 (Cumulative Sum)
            const prod = sA * sB;
            const raw = BigInt.asIntN(40, this.mr) + prod;
            this.overflow = (raw > 0x7fffffffffn || raw < -0x8000000000n) ? 0x80 : 0x00;
            this.mr = raw & 0xffffffffffn;
        }
    }

    // ------------------------------------------------------------------------
    // 可変長ビット読み出し (VBR)
    // ------------------------------------------------------------------------
    readVbr() {
        let addr = this.vda;
        const b0 = this.readSa1((addr >> 16) & 0xff, addr & 0xffff) ?? 0;
        addr = (addr + 1) & 0xffffff;
        const b1 = this.readSa1((addr >> 16) & 0xff, addr & 0xffff) ?? 0;
        addr = (addr + 1) & 0xffffff;
        const b2 = this.readSa1((addr >> 16) & 0xff, addr & 0xffff) ?? 0;

        const word24 = b0 | (b1 << 8) | (b2 << 16);
        return (word24 >>> this.vbit) & 0xffff;
    }

    advanceVbr(bits) {
        this.vbit += bits;
        this.vda = (this.vda + (this.vbit >> 3)) & 0xffffff;
        this.vbit &= 7;
    }

    // ------------------------------------------------------------------------
    // SA-1 通常 DMA
    // ------------------------------------------------------------------------
    execNormalDma() {
        if ((this.dcnt & 0x20) !== 0) return; // キャラクタ変換モードは別処理

        const srcDev = this.dcnt & 0x03;        // 0:ROM, 1:BW-RAM, 2:I-RAM
        const dstDev = (this.dcnt >> 2) & 0x01; // 0:I-RAM, 1:BW-RAM
        let len = this.dtc || 0x10000;

        for (let i = 0; i < len; i++) {
            let val = 0;
            if (srcDev === 0) val = this.readSa1((this.sda >> 16) & 0xff, this.sda & 0xffff) ?? 0;
            else if (srcDev === 1) val = this.bwram[this.sda & 0x3ffff];
            else if (srcDev === 2) val = this.iram[this.sda & 0x07ff];

            if (dstDev === 0) this.iram[this.dda & 0x07ff] = val;
            else this.bwram[this.dda & 0x3ffff] = val;

            this.sda = (this.sda + 1) & 0xffffff;
            this.dda = (this.dda + 1) & 0xffffff;
        }

        this.dtc = 0;
        this.cfr |= 0x20; // DMA終了フラグ
        if (this.cie & 0x20) this.cpu.irq();
    }

    // ------------------------------------------------------------------------
    // キャラクタ変換 DMA (Type 1: BW-RAM -> I-RAM タイル変換)
    // ------------------------------------------------------------------------
    execCharConvType1() {
        const bppMode = this.cdma & 0x03; // 0:8bpp, 1:4bpp, 2:2bpp
        const bpp = bppMode === 0 ? 8 : (bppMode === 1 ? 4 : 2);
        const widthTiles = 1 << ((this.cdma >> 2) & 0x07);
        const mask = (1 << bpp) - 1;
        const pixPerByte = 8 / bpp;
        const bytesPerRow = (widthTiles * 8) / pixPerByte;

        for (let tx = 0; tx < widthTiles; tx++) {
            const dstBase = (this.dda + tx * (bpp * 8)) & 0x07ff;
            for (let y = 0; y < 8; y++) {
                const rowAddr = (this.sda + y * bytesPerRow + tx * (8 / pixPerByte)) & 0x3ffff;
                for (let p = 0; p < bpp; p += 2) {
                    let plane0 = 0, plane1 = 0;
                    for (let x = 0; x < 8; x++) {
                        const bIdx = Math.floor(x / pixPerByte);
                        const shift = (x % pixPerByte) * bpp;
                        const pixel = (this.bwram[(rowAddr + bIdx) & 0x3ffff] >> shift) & mask;
                        const bit = 7 - x;
                        if (pixel & (1 << p)) plane0 |= (1 << bit);
                        if (pixel & (1 << (p + 1))) plane1 |= (1 << bit);
                    }
                    const outOff = (dstBase + (p >> 1) * 16 + y * 2) & 0x07ff;
                    this.iram[outOff] = plane0;
                    this.iram[(outOff + 1) & 0x07ff] = plane1;
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // キャラクタ変換 DMA (Type 2: BRFレジスタ -> I-RAM)
    // ------------------------------------------------------------------------
    execCharConvType2(brfOffset) {
        const bppMode = this.cdma & 0x03;
        const bpp = bppMode === 0 ? 8 : (bppMode === 1 ? 4 : 2);
        const line = (this.dda >> 1) & 0x07;
        const dstBase = this.dda & 0x07f0;

        for (let p = 0; p < bpp; p += 2) {
            let plane0 = 0, plane1 = 0;
            for (let x = 0; x < 8; x++) {
                const raw = this.brf[brfOffset + (x >> 1)];
                const pixel = (bpp === 2)
                    ? ((this.brf[brfOffset + (x >> 2)] >> ((x & 3) * 2)) & 0x03)
                    : ((raw >> ((x & 1) * 4)) & 0x0f);
                const bit = 7 - x;
                if (pixel & (1 << p)) plane0 |= (1 << bit);
                if (pixel & (1 << (p + 1))) plane1 |= (1 << bit);
            }
            const outOff = (dstBase + (p >> 1) * 16 + line * 2) & 0x07ff;
            this.iram[outOff] = plane0;
            this.iram[(outOff + 1) & 0x07ff] = plane1;
        }
        this.dda = (this.dda + 2) & 0xffffff;
    }

    // ------------------------------------------------------------------------
    // SA-1 実行ステップ (S-CPU 1サイクルにつき SA-1 は約3サイクル実行)
    // ------------------------------------------------------------------------
    step(cpuCycles) {
        // bit5 (SA-1 Reset) または bit6 (SA-1 RDY/Wait) が立っていれば停止
        if (this.ccnt & 0x60) return;

        // IRQ がペンディング中なら SA-1 側へ割り込み配送
        if ((this.cfr & this.cie & 0xa0) !== 0 && (this.cpu.p & 0x04) === 0) {
            const origVec = this.civ;
            this.cpu.waiting = false;
            if (!this.cpu.e) this.cpu.push8(this.cpu.pbr);
            this.cpu.push16(this.cpu.pc);
            this.cpu.push8(this.cpu.p);
            this.cpu.p |= 0x04;
            this.cpu.p &= ~0x08;
            this.cpu.pbr = 0x00;
            this.cpu.pc = origVec;
        }

        // 10.74MHz / 3.58MHz ≒ 3倍速
        this.cycleAcc += cpuCycles * 3;
        while (this.cycleAcc > 0) {
            if (this.ccnt & 0x60) {
                this.cycleAcc = 0;
                break;
            }
            const prev = this.cpu.cycles;
            this.cpu.step();
            let used = this.cpu.cycles - prev;
            if (used <= 0) used = 2;
            this.cycleAcc -= used;
        }
    }

    // メインCPU向けの IRQ ライン状態
    pollIrq() {
        return (this.sfr & this.sie & 0xa0) !== 0;
    }
}