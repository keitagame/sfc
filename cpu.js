class cpu {
    constructor(bus) {
        this.bus = bus;
        this.a = 0x0000;  // Accumulator (C = B:A)
        this.x = 0x0000;  // X Index
        this.y = 0x0000;  // Y Index
        this.sp = 0x01ff; // Stack Pointer (エミュレーションモード初期値)
        this.dp = 0x0000; // Direct Page
        this.pc = 0x0000; // Program Counter

        // 8ビットレジスタ群
        this.dbr = 0x00;  // Data Bank Register
        this.pbr = 0x00;  // Program Bank Register
        this.p = 0x34;    // Processor Status (NVMXDIZC)
        this.e = true;    // Emulation Mode Flag (起動時は6502互換モード)

        this.cycles = 0;
        this.waiting = false; // WAI命令待機フラグ
    }

    reset() {
        this.e = true;
        this.p = 0x34;
        this.sp = 0x01ff;
        this.dp = 0x0000;
        this.dbr = 0x00;
        this.pbr = 0x00;
        this.waiting = false;
        const low = this.bus.read(0x00fffc);
        const high = this.bus.read(0x00fffd);
        this.pc = (high << 8) | low;
    }

    fetch8() {
        const addr = (this.pbr << 16) | this.pc;
        const val = this.bus.read(addr);
        this.pc = (this.pc + 1) & 0xffff;
        return val;
    }
    // ==========================================
    // レジスタ幅判定・フラグ操作ヘルパー
    // ==========================================
    get is8BitA() {
        return this.e || (this.p & 0x20) !== 0; // E=1 または M=1
    }

    get is8BitXY() {
        return this.e || (this.p & 0x10) !== 0; // E=1 または X=1
    }

    setFlag(mask, cond) {
        if (cond) this.p |= mask;
        else this.p &= ~mask;
    }

    updateNZ8(val) {
        this.setFlag(0x80, (val & 0x80) !== 0);
        this.setFlag(0x02, (val & 0xff) === 0);
    }

    updateNZ16(val) {
        this.setFlag(0x80, (val & 0x8000) !== 0);
        this.setFlag(0x02, (val & 0xffff) === 0);
    }

    // ==========================================
    // フェッチ・メモリ読み書き・スタックヘルパー
    // ==========================================
    fetch16() {
        const low = this.fetch8();
        const high = this.fetch8();
        return (high << 8) | low;
    }

    fetch24() {
        const low = this.fetch8();
        const mid = this.fetch8();
        const high = this.fetch8();
        return (high << 16) | (mid << 8) | low;
    }

    read16(addr) {
        const low = this.bus.read(addr);
        const high = this.bus.read((addr + 1) & 0xffffff);
        return (high << 8) | low;
    }

    write16(addr, val) {
        this.bus.write(addr, val & 0xff);
        this.bus.write((addr + 1) & 0xffffff, (val >> 8) & 0xff);
    }

    push8(val) {
        this.bus.write(0x000000 | this.sp, val & 0xff);
        if (this.e) {
            this.sp = 0x0100 | ((this.sp - 1) & 0xff);
        } else {
            this.sp = (this.sp - 1) & 0xffff;
        }
    }

    pull8() {
        if (this.e) {
            this.sp = 0x0100 | ((this.sp + 1) & 0xff);
        } else {
            this.sp = (this.sp + 1) & 0xffff;
        }
        return this.bus.read(0x000000 | this.sp);
    }

    push16(val) {
        this.push8((val >> 8) & 0xff);
        this.push8(val & 0xff);
    }

    pull16() {
        const low = this.pull8();
        const high = this.pull8();
        return (high << 8) | low;
    }

    // ==========================================
    // 主要アドレッシングモード（実効24bitアドレス計算）
    // ==========================================
    addrDp() {
        return (this.dp + this.fetch8()) & 0xffff;
    }

    addrDpX() {
        return (this.dp + this.fetch8() + this.x) & 0xffff;
    }

    addrAbs() {
        return (this.dbr << 16) | this.fetch16();
    }

    addrAbsX() {
        return (((this.dbr << 16) | this.fetch16()) + this.x) & 0xffffff;
    }

    addrAbsY() {
        return (((this.dbr << 16) | this.fetch16()) + this.y) & 0xffffff;
    }

    addrLong() {
        return this.fetch24();
    }

    addrLongX() {
        return (this.fetch24() + this.x) & 0xffffff;
    }

    addrDpIndLong() {
        const dpAddr = (this.dp + this.fetch8()) & 0xffff;
        const low = this.bus.read(dpAddr);
        const mid = this.bus.read((dpAddr + 1) & 0xffff);
        const bank = this.bus.read((dpAddr + 2) & 0xffff);
        return (bank << 16) | (mid << 8) | low;
    }

    addrDpIndLongY() {
        return (this.addrDpIndLong() + this.y) & 0xffffff;
    }

    // ==========================================
    // 割り込み処理 (NMI / IRQ)
    // ==========================================
    nmi() {
        this.waiting = false;
        if (!this.e) this.push8(this.pbr);
        this.push16(this.pc);
        this.push8(this.p);
        this.p |= 0x04;  // Iフラグセット
        this.p &= ~0x08; // Dフラグクリア
        this.pbr = 0x00;
        this.pc = this.read16(this.e ? 0x00fffa : 0x00ffea);
        this.cycles += 8;
    }

    irq() {
        if ((this.p & 0x04) !== 0) {
            this.waiting = false; // WAIはIフラグ=1でも起床し、次の命令へ進む(ベクタは取らない)
            return;
        }
        this.waiting = false;
        if (!this.e) this.push8(this.pbr);
        this.push16(this.pc);
        this.push8(this.p);
        this.p |= 0x04;
        this.p &= ~0x08;
        this.pbr = 0x00;
        this.pc = this.read16(this.e ? 0x00fffe : 0x00ffee);
        this.cycles += 8;
    }
    opLda(addr) {
        if (this.is8BitA) {
            const val = this.bus.read(addr);
            this.a = (this.a & 0xff00) | val;
            this.updateNZ8(val);
            this.cycles += 3;
        } else {
            this.a = this.read16(addr);
            this.updateNZ16(this.a);
            this.cycles += 4;
        }
    }

    opSta(addr) {
        if (this.is8BitA) {
            this.bus.write(addr, this.a & 0xff);
            this.cycles += 3;
        } else {
            this.write16(addr, this.a);
            this.cycles += 4;
        }
    }

    opLdx(addr) {
        if (this.is8BitXY) {
            this.x = this.bus.read(addr);
            this.updateNZ8(this.x);
            this.cycles += 3;
        } else {
            this.x = this.read16(addr);
            this.updateNZ16(this.x);
            this.cycles += 4;
        }
    }

    opLdy(addr) {
        if (this.is8BitXY) {
            this.y = this.bus.read(addr);
            this.updateNZ8(this.y);
            this.cycles += 3;
        } else {
            this.y = this.read16(addr);
            this.updateNZ16(this.y);
            this.cycles += 4;
        }
    }

    opStx(addr) {
        if (this.is8BitXY) {
            this.bus.write(addr, this.x & 0xff);
            this.cycles += 3;
        } else {
            this.write16(addr, this.x);
            this.cycles += 4;
        }
    }

    opSty(addr) {
        if (this.is8BitXY) {
            this.bus.write(addr, this.y & 0xff);
            this.cycles += 3;
        } else {
            this.write16(addr, this.y);
            this.cycles += 4;
        }
    }

    opStz(addr) {
        if (this.is8BitA) {
            this.bus.write(addr, 0x00);
            this.cycles += 3;
        } else {
            this.write16(addr, 0x0000);
            this.cycles += 4;
        }
    }

    branchIf(cond) {
        const offset = (this.fetch8() << 24) >> 24; // 符号付き8bit変換
        if (cond) {
            this.pc = (this.pc + offset) & 0xffff;
            this.cycles += 3;
        } else {
            this.cycles += 2;
        }
    }
    // エミュレーションモード時のページ内ラップ補正
    addrDpX() {
        if (this.e && (this.dp & 0xff) === 0) {
            return (this.dp | ((this.fetch8() + this.x) & 0xff)) & 0xffff;
        }
        return (this.dp + this.fetch8() + this.x) & 0xffff;
    }

    addrDpY() {
        if (this.e && (this.dp & 0xff) === 0) {
            return (this.dp | ((this.fetch8() + this.y) & 0xff)) & 0xffff;
        }
        return (this.dp + this.fetch8() + this.y) & 0xffff;
    }
    addrDpY() {
        return (this.dp + this.fetch8() + this.y) & 0xffff;
    }

    addrDpInd() {
        const dpAddr = (this.dp + this.fetch8()) & 0xffff;
        const low = this.bus.read(dpAddr);
        const high = this.bus.read((dpAddr + 1) & 0xffff);
        return (this.dbr << 16) | (high << 8) | low;
    }

    addrDpIndY() {
        return (this.addrDpInd() + this.y) & 0xffffff;
    }

    addrSr() {
        return (this.sp + this.fetch8()) & 0xffff;
    }

    addrSrIndY() {
        const srAddr = (this.sp + this.fetch8()) & 0xffff;
        const low = this.bus.read(srAddr);
        const high = this.bus.read((srAddr + 1) & 0xffff);
        return (((this.dbr << 16) | (high << 8) | low) + this.y) & 0xffffff;
    }
    opCmp(val) {
        if (this.is8BitA) {
            const a8 = this.a & 0xff;
            const res = a8 - (val & 0xff);
            this.setFlag(0x01, a8 >= (val & 0xff));
            this.updateNZ8(res);
        } else {
            const res = this.a - (val & 0xffff);
            this.setFlag(0x01, this.a >= (val & 0xffff));
            this.updateNZ16(res);
        }
    }

    opCpx(val) {
        if (this.is8BitXY) {
            const res = this.x - (val & 0xff);
            this.setFlag(0x01, this.x >= (val & 0xff));
            this.updateNZ8(res);
        } else {
            const res = this.x - (val & 0xffff);
            this.setFlag(0x01, this.x >= (val & 0xffff));
            this.updateNZ16(res);
        }
    }

    opCpy(val) {
        if (this.is8BitXY) {
            const res = this.y - (val & 0xff);
            this.setFlag(0x01, this.y >= (val & 0xff));
            this.updateNZ8(res);
        } else {
            const res = this.y - (val & 0xffff);
            this.setFlag(0x01, this.y >= (val & 0xffff));
            this.updateNZ16(res);
        }
    }

    opAnd(val) {
        if (this.is8BitA) {
            const res = (this.a & val) & 0xff;
            this.a = (this.a & 0xff00) | res;
            this.updateNZ8(res);
        } else {
            this.a = (this.a & val) & 0xffff;
            this.updateNZ16(this.a);
        }
    }

    opOra(val) {
        if (this.is8BitA) {
            const res = (this.a | val) & 0xff;
            this.a = (this.a & 0xff00) | res;
            this.updateNZ8(res);
        } else {
            this.a = (this.a | val) & 0xffff;
            this.updateNZ16(this.a);
        }
    }

    opEor(val) {
        if (this.is8BitA) {
            const res = (this.a ^ val) & 0xff;
            this.a = (this.a & 0xff00) | res;
            this.updateNZ8(res);
        } else {
            this.a = (this.a ^ val) & 0xffff;
            this.updateNZ16(this.a);
        }
    }

    adcDec(a, v, nib) {
        let c = this.p & 1, r = 0;
        for (let i = 0; i < nib; i++) {
            const sh = i * 4;
            let n = ((a >> sh) & 15) + ((v >> sh) & 15) + c;
            if (i < nib - 1) {
                if (n > 9) n += 6;
                c = n > 15 ? 1 : 0;
                r |= (n & 15) << sh;
            } else {
                const pre = r | ((n & 15) << sh);
                this.setFlag(0x40, (~(a ^ v) & (a ^ pre) & (1 << (nib * 4 - 1))) !== 0);
                if (n > 9) n += 6;
                c = n > 15 ? 1 : 0;
                r |= (n & 15) << sh;
            }
        }
        this.setFlag(0x01, c === 1);
        return r;
    }

    sbcDec(a, v, nib) {
        v = (~v) & ((1 << (nib * 4)) - 1);
        let c = this.p & 1, r = 0;
        for (let i = 0; i < nib; i++) {
            const sh = i * 4;
            let n = ((a >> sh) & 15) + ((v >> sh) & 15) + c;
            if (i < nib - 1) {
                if (n <= 15) n -= 6;
                c = n > 15 ? 1 : 0;
                r |= (n & 15) << sh;
            } else {
                const pre = r | ((n & 15) << sh);
                this.setFlag(0x40, (~(a ^ v) & (a ^ pre) & (1 << (nib * 4 - 1))) !== 0);
                if (n <= 15) n -= 6;
                c = n > 15 ? 1 : 0;
                r |= (n & 15) << sh;
            }
        }
        this.setFlag(0x01, c === 1);
        return r;
    }

    opAdc(val) {
        const c = (this.p & 0x01) ? 1 : 0;
        const dec = (this.p & 0x08) !== 0;
        if (this.is8BitA) {
            const a8 = this.a & 0xff;
            const v8 = val & 0xff;
            if (dec) {
                const r = this.adcDec(a8, v8, 2);
                this.a = (this.a & 0xff00) | r;
                this.updateNZ8(r);
                return;
            }
            const res = a8 + v8 + c;
            this.setFlag(0x01, res > 0xff);
            this.setFlag(0x40, (~(a8 ^ v8) & (a8 ^ res) & 0x80) !== 0);
            this.a = (this.a & 0xff00) | (res & 0xff);
            this.updateNZ8(res);
        } else {
            const v16 = val & 0xffff;
            if (dec) {
                this.a = this.adcDec(this.a, v16, 4);
                this.updateNZ16(this.a);
                return;
            }
            const res = this.a + v16 + c;
            this.setFlag(0x01, res > 0xffff);
            this.setFlag(0x40, (~(this.a ^ v16) & (this.a ^ res) & 0x8000) !== 0);
            this.a = res & 0xffff;
            this.updateNZ16(this.a);
        }
    }

    opSbc(val) {
        if (this.p & 0x08) {
            if (this.is8BitA) {
                const r = this.sbcDec(this.a & 0xff, val & 0xff, 2);
                this.a = (this.a & 0xff00) | r;
                this.updateNZ8(r);
            } else {
                this.a = this.sbcDec(this.a, val & 0xffff, 4);
                this.updateNZ16(this.a);
            }
            return;
        }
        this.opAdc(this.is8BitA ? (~val & 0xff) : (~val & 0xffff));
    }

    opBit(val, isImm = false) {
        if (this.is8BitA) {
            const v8 = val & 0xff;
            this.setFlag(0x02, ((this.a & v8) & 0xff) === 0);
            if (!isImm) {
                this.setFlag(0x80, (v8 & 0x80) !== 0);
                this.setFlag(0x40, (v8 & 0x40) !== 0);
            }
        } else {
            const v16 = val & 0xffff;
            this.setFlag(0x02, ((this.a & v16) & 0xffff) === 0);
            if (!isImm) {
                this.setFlag(0x80, (v16 & 0x8000) !== 0);
                this.setFlag(0x40, (v16 & 0x4000) !== 0);
            }
        }
    }

    readMemA(addr) {
        return this.is8BitA ? this.bus.read(addr) : this.read16(addr);
    }

    readMemXY(addr) {
        return this.is8BitXY ? this.bus.read(addr) : this.read16(addr);
    }
    // ==========================================
    // 追加アドレッシングモード（間接X / インデックス / ロング間接）
    // ==========================================
    addrDpXInd() {
        const dpAddr = (this.dp + this.fetch8() + this.x) & 0xffff;
        const low = this.bus.read(dpAddr);
        const high = this.bus.read((dpAddr + 1) & 0xffff);
        return (this.dbr << 16) | (high << 8) | low;
    }

    // ==========================================
    // メモリ上のビットシフト・テスト＆リセット/セットヘルパー
    // ==========================================
    opAslMem(addr) {
        if (this.is8BitA) {
            const val = this.bus.read(addr);
            this.setFlag(0x01, (val & 0x80) !== 0);
            const res = (val << 1) & 0xff;
            this.bus.write(addr, res);
            this.updateNZ8(res);
            this.cycles += 5;
        } else {
            const val = this.read16(addr);
            this.setFlag(0x01, (val & 0x8000) !== 0);
            const res = (val << 1) & 0xffff;
            this.write16(addr, res);
            this.updateNZ16(res);
            this.cycles += 7;
        }
    }

    opLsrMem(addr) {
        if (this.is8BitA) {
            const val = this.bus.read(addr);
            this.setFlag(0x01, (val & 0x01) !== 0);
            const res = val >>> 1;
            this.bus.write(addr, res);
            this.updateNZ8(res);
            this.cycles += 5;
        } else {
            const val = this.read16(addr);
            this.setFlag(0x01, (val & 0x0001) !== 0);
            const res = val >>> 1;
            this.write16(addr, res);
            this.updateNZ16(res);
            this.cycles += 7;
        }
    }

    opRolMem(addr) {
        const c = (this.p & 0x01) ? 1 : 0;
        if (this.is8BitA) {
            const val = this.bus.read(addr);
            this.setFlag(0x01, (val & 0x80) !== 0);
            const res = ((val << 1) | c) & 0xff;
            this.bus.write(addr, res);
            this.updateNZ8(res);
            this.cycles += 5;
        } else {
            const val = this.read16(addr);
            this.setFlag(0x01, (val & 0x8000) !== 0);
            const res = ((val << 1) | c) & 0xffff;
            this.write16(addr, res);
            this.updateNZ16(res);
            this.cycles += 7;
        }
    }

    opRorMem(addr) {
        const c = (this.p & 0x01) ? 1 : 0;
        if (this.is8BitA) {
            const val = this.bus.read(addr);
            this.setFlag(0x01, (val & 0x01) !== 0);
            const res = (val >>> 1) | (c << 7);
            this.bus.write(addr, res);
            this.updateNZ8(res);
            this.cycles += 5;
        } else {
            const val = this.read16(addr);
            this.setFlag(0x01, (val & 0x0001) !== 0);
            const res = (val >>> 1) | (c << 15);
            this.write16(addr, res);
            this.updateNZ16(res);
            this.cycles += 7;
        }
    }

    opTrb(addr) {
        if (this.is8BitA) {
            const val = this.bus.read(addr);
            const a8 = this.a & 0xff;
            this.setFlag(0x02, (val & a8) === 0);
            this.bus.write(addr, val & ~a8);
            this.cycles += 5;
        } else {
            const val = this.read16(addr);
            this.setFlag(0x02, (val & this.a) === 0);
            this.write16(addr, val & ~this.a);
            this.cycles += 7;
        }
    }

    opTsb(addr) {
        if (this.is8BitA) {
            const val = this.bus.read(addr);
            const a8 = this.a & 0xff;
            this.setFlag(0x02, (val & a8) === 0);
            this.bus.write(addr, val | a8);
            this.cycles += 5;
        } else {
            const val = this.read16(addr);
            this.setFlag(0x02, (val & this.a) === 0);
            this.write16(addr, val | this.a);
            this.cycles += 7;
        }
    }
    step() {
        if (this.waiting) {
            this.cycles += 2;
            return;
        }

        const opcode = this.fetch8();

        switch (opcode) {
            // --- フラグ・モード切替 ---
            case 0x18: this.p &= ~0x01; this.cycles += 2; break; // CLC
            case 0x38: this.p |= 0x01;  this.cycles += 2; break; // SEC
            case 0x58: this.p &= ~0x04; this.cycles += 2; break; // CLI
            case 0x78: this.p |= 0x04;  this.cycles += 2; break; // SEI
            case 0xb8: this.p &= ~0x40; this.cycles += 2; break; // CLV
            case 0xd8: this.p &= ~0x08; this.cycles += 2; break; // CLD
            case 0xf8: this.p |= 0x08;  this.cycles += 2; break; // SED
            case 0xfb: { // XCE (CarryとEmulationフラグの交換)
                const oldC = (this.p & 0x01) !== 0;
                this.setFlag(0x01, this.e);
                this.e = oldC;
                if (this.e) {
                    this.p |= 0x30;
                    this.sp = 0x0100 | (this.sp & 0xff);
                    this.x &= 0xff;
                    this.y &= 0xff;
                }
                this.cycles += 2;
                break;
            }
            case 0xc2: { // REP #imm
                const mask = this.fetch8();
                this.p &= ~mask;
                if (this.e) this.p |= 0x30;
                this.cycles += 3;
                break;
            }
            case 0xe2: { // SEP #imm
                const mask = this.fetch8();
                this.p |= mask;
                if (this.is8BitXY) {
                    this.x &= 0xff;
                    this.y &= 0xff;
                }
                this.cycles += 3;
                break;
            }

            // --- LDA ---
            case 0xa9: { // LDA #imm
                if (this.is8BitA) {
                    const val = this.fetch8();
                    this.a = (this.a & 0xff00) | val;
                    this.updateNZ8(val);
                    this.cycles += 2;
                } else {
                    this.a = this.fetch16();
                    this.updateNZ16(this.a);
                    this.cycles += 3;
                }
                break;
            }
            case 0xa5: this.opLda(this.addrDp()); break;
            case 0xb5: this.opLda(this.addrDpX()); break;
            case 0xad: this.opLda(this.addrAbs()); break;
            case 0xbd: this.opLda(this.addrAbsX()); break;
            case 0xb9: this.opLda(this.addrAbsY()); break;
            case 0xaf: this.opLda(this.addrLong()); break;
            case 0xbf: this.opLda(this.addrLongX()); break;
            case 0xa7: this.opLda(this.addrDpIndLong()); break;
            case 0xb7: this.opLda(this.addrDpIndLongY()); break;

            // --- STA ---
            case 0x85: this.opSta(this.addrDp()); break;
            case 0x95: this.opSta(this.addrDpX()); break;
            case 0x8d: this.opSta(this.addrAbs()); break;
            case 0x9d: this.opSta(this.addrAbsX()); break;
            case 0x99: this.opSta(this.addrAbsY()); break;
            case 0x8f: this.opSta(this.addrLong()); break;
            case 0x9f: this.opSta(this.addrLongX()); break;
            case 0x87: this.opSta(this.addrDpIndLong()); break;
            case 0x97: this.opSta(this.addrDpIndLongY()); break;

            // --- LDX / LDY / STX / STY / STZ ---
            case 0xa2: { // LDX #imm
                if (this.is8BitXY) {
                    this.x = this.fetch8();
                    this.updateNZ8(this.x);
                    this.cycles += 2;
                } else {
                    this.x = this.fetch16();
                    this.updateNZ16(this.x);
                    this.cycles += 3;
                }
                break;
            }
            case 0xa6: this.opLdx(this.addrDp()); break;
            case 0xae: this.opLdx(this.addrAbs()); break;
            case 0xa0: { // LDY #imm
                if (this.is8BitXY) {
                    this.y = this.fetch8();
                    this.updateNZ8(this.y);
                    this.cycles += 2;
                } else {
                    this.y = this.fetch16();
                    this.updateNZ16(this.y);
                    this.cycles += 3;
                }
                break;
            }
            case 0xa4: this.opLdy(this.addrDp()); break;
            case 0xac: this.opLdy(this.addrAbs()); break;
            case 0x86: this.opStx(this.addrDp()); break;
            case 0x8e: this.opStx(this.addrAbs()); break;
            case 0x84: this.opSty(this.addrDp()); break;
            case 0x8c: this.opSty(this.addrAbs()); break;
            case 0x64: this.opStz(this.addrDp()); break;
            case 0x74: this.opStz(this.addrDpX()); break;
            case 0x9c: this.opStz(this.addrAbs()); break;
            case 0x9e: this.opStz(this.addrAbsX()); break;

            // --- レジスタ間転送 ---
            case 0x1b: // TCS
                this.sp = this.e ? (0x0100 | (this.a & 0xff)) : this.a;
                this.cycles += 2;
                break;
            case 0x5b: // TCD
                this.dp = this.a;
                this.updateNZ16(this.dp);
                this.cycles += 2;
                break;
            case 0x7b: // TDC
                this.a = this.dp;
                this.updateNZ16(this.a);
                this.cycles += 2;
                break;
            case 0x3b: // TSC
                this.a = this.sp;
                this.updateNZ16(this.a);
                this.cycles += 2;
                break;
            case 0xaa: // TAX
                if (this.is8BitXY) { this.x = this.a & 0xff; this.updateNZ8(this.x); }
                else { this.x = this.a; this.updateNZ16(this.x); }
                this.cycles += 2;
                break;
            case 0xa8: // TAY
                if (this.is8BitXY) { this.y = this.a & 0xff; this.updateNZ8(this.y); }
                else { this.y = this.a; this.updateNZ16(this.y); }
                this.cycles += 2;
                break;
            case 0x8a: // TXA
                if (this.is8BitA) { this.a = (this.a & 0xff00) | (this.x & 0xff); this.updateNZ8(this.a); }
                else { this.a = this.x; this.updateNZ16(this.a); }
                this.cycles += 2;
                break;
            case 0x98: // TYA
                if (this.is8BitA) { this.a = (this.a & 0xff00) | (this.y & 0xff); this.updateNZ8(this.a); }
                else { this.a = this.y; this.updateNZ16(this.a); }
                this.cycles += 2;
                break;
            case 0x9a: // TXS
                this.sp = this.e ? (0x0100 | (this.x & 0xff)) : this.x;
                this.cycles += 2;
                break;
            case 0xba: // TSX
                if (this.is8BitXY) { this.x = this.sp & 0xff; this.updateNZ8(this.x); }
                else { this.x = this.sp; this.updateNZ16(this.x); }
                this.cycles += 2;
                break;
            case 0xeb: { // XBA (Aの上位バイトと下位バイトを交換)
                const low = this.a & 0xff;
                const high = (this.a >> 8) & 0xff;
                this.a = (low << 8) | high;
                this.updateNZ8(this.a & 0xff);
                this.cycles += 3;
                break;
            }

            // --- スタック ---
            case 0x48: // PHA
                if (this.is8BitA) { this.push8(this.a); this.cycles += 3; }
                else { this.push16(this.a); this.cycles += 4; }
                break;
            case 0x68: // PLA
                if (this.is8BitA) {
                    const val = this.pull8();
                    this.a = (this.a & 0xff00) | val;
                    this.updateNZ8(val);
                    this.cycles += 4;
                } else {
                    this.a = this.pull16();
                    this.updateNZ16(this.a);
                    this.cycles += 5;
                }
                break;
            case 0xda: // PHX
                if (this.is8BitXY) { this.push8(this.x); this.cycles += 3; }
                else { this.push16(this.x); this.cycles += 4; }
                break;
            case 0xfa: // PLX
                if (this.is8BitXY) { this.x = this.pull8(); this.updateNZ8(this.x); this.cycles += 4; }
                else { this.x = this.pull16(); this.updateNZ16(this.x); this.cycles += 5; }
                break;
            case 0x5a: // PHY
                if (this.is8BitXY) { this.push8(this.y); this.cycles += 3; }
                else { this.push16(this.y); this.cycles += 4; }
                break;
            case 0x7a: // PLY
                if (this.is8BitXY) { this.y = this.pull8(); this.updateNZ8(this.y); this.cycles += 4; }
                else { this.y = this.pull16(); this.updateNZ16(this.y); this.cycles += 5; }
                break;
            case 0x8b: this.push8(this.dbr); this.cycles += 3; break; // PHB
            case 0xab: this.dbr = this.pull8(); this.updateNZ8(this.dbr); this.cycles += 4; break; // PLB
            case 0x4b: this.push8(this.pbr); this.cycles += 3; break; // PHK
            case 0x0b: this.push16(this.dp); this.cycles += 4; break; // PHD
            case 0x2b: this.dp = this.pull16(); this.updateNZ16(this.dp); this.cycles += 5; break; // PLD
            case 0x08: this.push8(this.p); this.cycles += 3; break; // PHP
            case 0x28: // PLP
                this.p = this.pull8();
                if (this.e) this.p |= 0x30;
                if (this.is8BitXY) { this.x &= 0xff; this.y &= 0xff; }
                this.cycles += 4;
                break;

            // --- ジャンプ・サブルーチン・分岐 ---
            case 0x4c: this.pc = this.fetch16(); this.cycles += 3; break; // JMP abs
            case 0x5c: { // JML long
                const addr = this.fetch24();
                this.pbr = (addr >> 16) & 0xff;
                this.pc = addr & 0xffff;
                this.cycles += 4;
                break;
            }
            case 0x20: { // JSR abs
                const target = this.fetch16();
                this.push16((this.pc - 1) & 0xffff);
                this.pc = target;
                this.cycles += 6;
                break;
            }
            case 0x22: { // JSL long
                const target = this.fetch24();
                this.push8(this.pbr);
                this.push16((this.pc - 1) & 0xffff);
                this.pbr = (target >> 16) & 0xff;
                this.pc = target & 0xffff;
                this.cycles += 8;
                break;
            }
            case 0x60: this.pc = (this.pull16() + 1) & 0xffff; this.cycles += 6; break; // RTS
            case 0x6b: // RTL
                this.pc = (this.pull16() + 1) & 0xffff;
                this.pbr = this.pull8();
                this.cycles += 6;
                break;
            case 0x40: // RTI
                this.p = this.pull8();
                if (this.e) this.p |= 0x30;
                if (this.is8BitXY) { this.x &= 0xff; this.y &= 0xff; }
                this.pc = this.pull16();
                if (!this.e) this.pbr = this.pull8();
                this.cycles += 6;
                break;
            case 0x80: this.branchIf(true); break;                        // BRA
            case 0x10: this.branchIf((this.p & 0x80) === 0); break;       // BPL
            case 0x30: this.branchIf((this.p & 0x80) !== 0); break;       // BMI
            case 0x50: this.branchIf((this.p & 0x40) === 0); break;       // BVC
            case 0x70: this.branchIf((this.p & 0x40) !== 0); break;       // BVS
            case 0x90: this.branchIf((this.p & 0x01) === 0); break;       // BCC
            case 0xb0: this.branchIf((this.p & 0x01) !== 0); break;       // BCS
            case 0xd0: this.branchIf((this.p & 0x02) === 0); break;       // BNE
            case 0xf0: this.branchIf((this.p & 0x02) !== 0); break;       // BEQ

            // --- インクリメント・デクリメント・その他 ---
            case 0xe8: // INX
                if (this.is8BitXY) { this.x = (this.x + 1) & 0xff; this.updateNZ8(this.x); }
                else { this.x = (this.x + 1) & 0xffff; this.updateNZ16(this.x); }
                this.cycles += 2;
                break;
            case 0xca: // DEX
                if (this.is8BitXY) { this.x = (this.x - 1) & 0xff; this.updateNZ8(this.x); }
                else { this.x = (this.x - 1) & 0xffff; this.updateNZ16(this.x); }
                this.cycles += 2;
                break;
            case 0xc8: // INY
                if (this.is8BitXY) { this.y = (this.y + 1) & 0xff; this.updateNZ8(this.y); }
                else { this.y = (this.y + 1) & 0xffff; this.updateNZ16(this.y); }
                this.cycles += 2;
                break;
            case 0x88: // DEY
                if (this.is8BitXY) { this.y = (this.y - 1) & 0xff; this.updateNZ8(this.y); }
                else { this.y = (this.y - 1) & 0xffff; this.updateNZ16(this.y); }
                this.cycles += 2;
                break;
            case 0x1a: // INC A
                if (this.is8BitA) {
                    const val = (this.a + 1) & 0xff;
                    this.a = (this.a & 0xff00) | val;
                    this.updateNZ8(val);
                } else {
                    this.a = (this.a + 1) & 0xffff;
                    this.updateNZ16(this.a);
                }
                this.cycles += 2;
                break;
            case 0x3a: // DEC A
                if (this.is8BitA) {
                    const val = (this.a - 1) & 0xff;
                    this.a = (this.a & 0xff00) | val;
                    this.updateNZ8(val);
                } else {
                    this.a = (this.a - 1) & 0xffff;
                    this.updateNZ16(this.a);
                }
                this.cycles += 2;
                break;
            case 0xea: this.cycles += 2; break; // NOP
            case 0xcb: this.waiting = true; this.cycles += 3; break; // WAI
            // --- 追加の LDA / STA（間接・スタック相対） ---
            case 0xb2: this.opLda(this.addrDpInd()); break;
            case 0xb1: this.opLda(this.addrDpIndY()); break;
            case 0xa3: this.opLda(this.addrSr()); break;
            case 0xb3: this.opLda(this.addrSrIndY()); break;
            case 0x92: this.opSta(this.addrDpInd()); break;
            case 0x91: this.opSta(this.addrDpIndY()); break;
            case 0x83: this.opSta(this.addrSr()); break;
            case 0x93: this.opSta(this.addrSrIndY()); break;

            // --- CMP / CPX / CPY ---
            case 0xc9: this.opCmp(this.is8BitA ? this.fetch8() : this.fetch16()); this.cycles += 2; break;
            case 0xc5: this.opCmp(this.readMemA(this.addrDp())); this.cycles += 3; break;
            case 0xd5: this.opCmp(this.readMemA(this.addrDpX())); this.cycles += 4; break;
            case 0xcd: this.opCmp(this.readMemA(this.addrAbs())); this.cycles += 4; break;
            case 0xdd: this.opCmp(this.readMemA(this.addrAbsX())); this.cycles += 4; break;
            case 0xd9: this.opCmp(this.readMemA(this.addrAbsY())); this.cycles += 4; break;
            case 0xcf: this.opCmp(this.readMemA(this.addrLong())); this.cycles += 5; break;
            case 0xdf: this.opCmp(this.readMemA(this.addrLongX())); this.cycles += 5; break;
            case 0xe0: this.opCpx(this.is8BitXY ? this.fetch8() : this.fetch16()); this.cycles += 2; break;
            case 0xe4: this.opCpx(this.readMemXY(this.addrDp())); this.cycles += 3; break;
            case 0xec: this.opCpx(this.readMemXY(this.addrAbs())); this.cycles += 4; break;
            case 0xc0: this.opCpy(this.is8BitXY ? this.fetch8() : this.fetch16()); this.cycles += 2; break;
            case 0xc4: this.opCpy(this.readMemXY(this.addrDp())); this.cycles += 3; break;
            case 0xcc: this.opCpy(this.readMemXY(this.addrAbs())); this.cycles += 4; break;

            // --- AND / ORA / EOR ---
            case 0x29: this.opAnd(this.is8BitA ? this.fetch8() : this.fetch16()); this.cycles += 2; break;
            case 0x25: this.opAnd(this.readMemA(this.addrDp())); this.cycles += 3; break;
            case 0x2d: this.opAnd(this.readMemA(this.addrAbs())); this.cycles += 4; break;
            case 0x3d: this.opAnd(this.readMemA(this.addrAbsX())); this.cycles += 4; break;
            case 0x2f: this.opAnd(this.readMemA(this.addrLong())); this.cycles += 5; break;
            case 0x09: this.opOra(this.is8BitA ? this.fetch8() : this.fetch16()); this.cycles += 2; break;
            case 0x05: this.opOra(this.readMemA(this.addrDp())); this.cycles += 3; break;
            case 0x0d: this.opOra(this.readMemA(this.addrAbs())); this.cycles += 4; break;
            case 0x1d: this.opOra(this.readMemA(this.addrAbsX())); this.cycles += 4; break;
            case 0x0f: this.opOra(this.readMemA(this.addrLong())); this.cycles += 5; break;
            case 0x49: this.opEor(this.is8BitA ? this.fetch8() : this.fetch16()); this.cycles += 2; break;
            case 0x45: this.opEor(this.readMemA(this.addrDp())); this.cycles += 3; break;
            case 0x4d: this.opEor(this.readMemA(this.addrAbs())); this.cycles += 4; break;
            case 0x5d: this.opEor(this.readMemA(this.addrAbsX())); this.cycles += 4; break;

            // --- ADC / SBC ---
            case 0x69: this.opAdc(this.is8BitA ? this.fetch8() : this.fetch16()); this.cycles += 2; break;
            case 0x65: this.opAdc(this.readMemA(this.addrDp())); this.cycles += 3; break;
            case 0x75: this.opAdc(this.readMemA(this.addrDpX())); this.cycles += 4; break;
            case 0x6d: this.opAdc(this.readMemA(this.addrAbs())); this.cycles += 4; break;
            case 0x7d: this.opAdc(this.readMemA(this.addrAbsX())); this.cycles += 4; break;
            case 0x79: this.opAdc(this.readMemA(this.addrAbsY())); this.cycles += 4; break;
            case 0x6f: this.opAdc(this.readMemA(this.addrLong())); this.cycles += 5; break;
            case 0xe9: this.opSbc(this.is8BitA ? this.fetch8() : this.fetch16()); this.cycles += 2; break;
            case 0xe5: this.opSbc(this.readMemA(this.addrDp())); this.cycles += 3; break;
            case 0xf5: this.opSbc(this.readMemA(this.addrDpX())); this.cycles += 4; break;
            case 0xed: this.opSbc(this.readMemA(this.addrAbs())); this.cycles += 4; break;
            case 0xfd: this.opSbc(this.readMemA(this.addrAbsX())); this.cycles += 4; break;
            case 0xf9: this.opSbc(this.readMemA(this.addrAbsY())); this.cycles += 4; break;
            case 0xef: this.opSbc(this.readMemA(this.addrLong())); this.cycles += 5; break;

            // --- BIT ---
            case 0x89: this.opBit(this.is8BitA ? this.fetch8() : this.fetch16(), true); this.cycles += 2; break;
            case 0x24: this.opBit(this.readMemA(this.addrDp())); this.cycles += 3; break;
            case 0x2c: this.opBit(this.readMemA(this.addrAbs())); this.cycles += 4; break;

            // --- ASL / LSR / ROL / ROR (Aレジスタ) ---
            case 0x0a: { // ASL A
                if (this.is8BitA) {
                    const a8 = this.a & 0xff;
                    this.setFlag(0x01, (a8 & 0x80) !== 0);
                    const res = (a8 << 1) & 0xff;
                    this.a = (this.a & 0xff00) | res;
                    this.updateNZ8(res);
                } else {
                    this.setFlag(0x01, (this.a & 0x8000) !== 0);
                    this.a = (this.a << 1) & 0xffff;
                    this.updateNZ16(this.a);
                }
                this.cycles += 2;
                break;
            }
            case 0x4a: { // LSR A
                if (this.is8BitA) {
                    const a8 = this.a & 0xff;
                    this.setFlag(0x01, (a8 & 0x01) !== 0);
                    const res = a8 >>> 1;
                    this.a = (this.a & 0xff00) | res;
                    this.updateNZ8(res);
                } else {
                    this.setFlag(0x01, (this.a & 0x0001) !== 0);
                    this.a = this.a >>> 1;
                    this.updateNZ16(this.a);
                }
                this.cycles += 2;
                break;
            }
            case 0x2a: { // ROL A
                const c = (this.p & 0x01) ? 1 : 0;
                if (this.is8BitA) {
                    const a8 = this.a & 0xff;
                    this.setFlag(0x01, (a8 & 0x80) !== 0);
                    const res = ((a8 << 1) | c) & 0xff;
                    this.a = (this.a & 0xff00) | res;
                    this.updateNZ8(res);
                } else {
                    this.setFlag(0x01, (this.a & 0x8000) !== 0);
                    this.a = ((this.a << 1) | c) & 0xffff;
                    this.updateNZ16(this.a);
                }
                this.cycles += 2;
                break;
            }
            case 0x6a: { // ROR A
                const c = (this.p & 0x01) ? 1 : 0;
                if (this.is8BitA) {
                    const a8 = this.a & 0xff;
                    this.setFlag(0x01, (a8 & 0x01) !== 0);
                    const res = (a8 >>> 1) | (c << 7);
                    this.a = (this.a & 0xff00) | res;
                    this.updateNZ8(res);
                } else {
                    this.setFlag(0x01, (this.a & 0x0001) !== 0);
                    this.a = (this.a >>> 1) | (c << 15);
                    this.updateNZ16(this.a);
                }
                this.cycles += 2;
                break;
            }

            // --- メモリ INC / DEC ---
            case 0xe6: case 0xee: { // INC dp / abs
                const addr = opcode === 0xe6 ? this.addrDp() : this.addrAbs();
                if (this.is8BitA) {
                    const val = (this.bus.read(addr) + 1) & 0xff;
                    this.bus.write(addr, val);
                    this.updateNZ8(val);
                } else {
                    const val = (this.read16(addr) + 1) & 0xffff;
                    this.write16(addr, val);
                    this.updateNZ16(val);
                }
                this.cycles += 5;
                break;
            }
            case 0xc6: case 0xce: { // DEC dp / abs
                const addr = opcode === 0xc6 ? this.addrDp() : this.addrAbs();
                if (this.is8BitA) {
                    const val = (this.bus.read(addr) - 1) & 0xff;
                    this.bus.write(addr, val);
                    this.updateNZ8(val);
                } else {
                    const val = (this.read16(addr) - 1) & 0xffff;
                    this.write16(addr, val);
                    this.updateNZ16(val);
                }
                this.cycles += 5;
                break;
            }

            // --- 間接ジャンプ / ブロック転送 ---
            case 0x6c: { // JMP (abs)
                const ptr = this.fetch16();
                this.pc = this.read16(ptr);
                this.cycles += 5;
                break;
            }
            case 0x7c: { // JMP (abs,X)
                const ptr = ((this.pbr << 16) | ((this.fetch16() + this.x) & 0xffff));
                this.pc = this.read16(ptr);
                this.cycles += 6;
                break;
            }
            case 0xdc: { // JML [abs]
                const ptr = this.fetch16();
                this.pc = this.read16(ptr);
                this.pbr = this.bus.read((ptr + 2) & 0xffff);
                this.cycles += 6;
                break;
            }
            case 0x54: { // MVN dstBank, srcBank
                const dstBank = this.fetch8();
                const srcBank = this.fetch8();
                this.dbr = dstBank;
                const val = this.bus.read((srcBank << 16) | this.x);
                this.bus.write((dstBank << 16) | this.y, val);
                if (this.is8BitXY) {
                    this.x = (this.x + 1) & 0xff;
                    this.y = (this.y + 1) & 0xff;
                } else {
                    this.x = (this.x + 1) & 0xffff;
                    this.y = (this.y + 1) & 0xffff;
                }
                this.a = (this.a - 1) & 0xffff;
                if (this.a !== 0xffff) {
                    this.pc = (this.pc - 3) & 0xffff;
                }
                this.cycles += 7;
                break;
            }
            // --- LDA / STA 残り全アドレッシングモード ---
            case 0xa1: this.opLda(this.addrDpXInd()); break;
            case 0x81: this.opSta(this.addrDpXInd()); break;

            // --- LDX / LDY / STX / STY 残りモード ---
            case 0xb6: this.opLdx(this.addrDpY()); break;
            case 0xbe: this.opLdx(this.addrAbsY()); break;
            case 0xb4: this.opLdy(this.addrDpX()); break;
            case 0xbc: this.opLdy(this.addrAbsX()); break;
            case 0x96: this.opStx(this.addrDpY()); break;
            case 0x94: this.opSty(this.addrDpX()); break;

            // --- TXY / TYX (65816固有のインデックス間転送) ---
            case 0x9b: // TXY
                if (this.is8BitXY) { this.y = this.x & 0xff; this.updateNZ8(this.y); }
                else { this.y = this.x; this.updateNZ16(this.y); }
                this.cycles += 2;
                break;
            case 0xbb: // TYX
                if (this.is8BitXY) { this.x = this.y & 0xff; this.updateNZ8(this.x); }
                else { this.x = this.y; this.updateNZ16(this.x); }
                this.cycles += 2;
                break;

            // --- 65816 スタックプッシュ命令 (PEA / PEI / PER) ---
            case 0xf4: { // PEA abs (16bit即値をそのままスタックに積む)
                this.push16(this.fetch16());
                this.cycles += 5;
                break;
            }
            case 0xd4: { // PEI (dp) (DP上の16bit値をスタックに積む)
                const dpAddr = (this.dp + this.fetch8()) & 0xffff;
                this.push16(this.read16(dpAddr));
                this.cycles += 6;
                break;
            }
            case 0x62: { // PER rel16 (PC相対16bitアドレスをスタックに積む)
                const offset = (this.fetch16() << 16) >> 16;
                this.push16((this.pc + offset) & 0xffff);
                this.cycles += 6;
                break;
            }

            // --- ロング分岐・間接サブルーチン ---
            case 0x82: { // BRL rel16 (無条件16bit相対ジャンプ)
                const offset = (this.fetch16() << 16) >> 16;
                this.pc = (this.pc + offset) & 0xffff;
                this.cycles += 4;
                break;
            }
            case 0xfc: { // JSR (abs,X)
                const ptr = (this.pbr << 16) | ((this.fetch16() + this.x) & 0xffff);
                this.push16((this.pc - 1) & 0xffff);
                this.pc = this.read16(ptr);
                this.cycles += 8;
                break;
            }

            // --- CMP / AND / ORA / EOR / ADC / SBC 残りアドレッシングモード ---
            // CMP
            case 0xc1: this.opCmp(this.readMemA(this.addrDpXInd())); this.cycles += 6; break;
            case 0xd2: this.opCmp(this.readMemA(this.addrDpInd())); this.cycles += 5; break;
            case 0xd1: this.opCmp(this.readMemA(this.addrDpIndY())); this.cycles += 5; break;
            case 0xc7: this.opCmp(this.readMemA(this.addrDpIndLong())); this.cycles += 6; break;
            case 0xd7: this.opCmp(this.readMemA(this.addrDpIndLongY())); this.cycles += 6; break;
            case 0xc3: this.opCmp(this.readMemA(this.addrSr())); this.cycles += 4; break;
            case 0xd3: this.opCmp(this.readMemA(this.addrSrIndY())); this.cycles += 7; break;

            // AND
            case 0x35: this.opAnd(this.readMemA(this.addrDpX())); this.cycles += 4; break;
            case 0x39: this.opAnd(this.readMemA(this.addrAbsY())); this.cycles += 4; break;
            case 0x3f: this.opAnd(this.readMemA(this.addrLongX())); this.cycles += 5; break;
            case 0x21: this.opAnd(this.readMemA(this.addrDpXInd())); this.cycles += 6; break;
            case 0x32: this.opAnd(this.readMemA(this.addrDpInd())); this.cycles += 5; break;
            case 0x31: this.opAnd(this.readMemA(this.addrDpIndY())); this.cycles += 5; break;
            case 0x27: this.opAnd(this.readMemA(this.addrDpIndLong())); this.cycles += 6; break;
            case 0x37: this.opAnd(this.readMemA(this.addrDpIndLongY())); this.cycles += 6; break;
            case 0x23: this.opAnd(this.readMemA(this.addrSr())); this.cycles += 4; break;
            case 0x33: this.opAnd(this.readMemA(this.addrSrIndY())); this.cycles += 7; break;

            // ORA
            case 0x15: this.opOra(this.readMemA(this.addrDpX())); this.cycles += 4; break;
            case 0x19: this.opOra(this.readMemA(this.addrAbsY())); this.cycles += 4; break;
            case 0x1f: this.opOra(this.readMemA(this.addrLongX())); this.cycles += 5; break;
            case 0x01: this.opOra(this.readMemA(this.addrDpXInd())); this.cycles += 6; break;
            case 0x12: this.opOra(this.readMemA(this.addrDpInd())); this.cycles += 5; break;
            case 0x11: this.opOra(this.readMemA(this.addrDpIndY())); this.cycles += 5; break;
            case 0x07: this.opOra(this.readMemA(this.addrDpIndLong())); this.cycles += 6; break;
            case 0x17: this.opOra(this.readMemA(this.addrDpIndLongY())); this.cycles += 6; break;
            case 0x03: this.opOra(this.readMemA(this.addrSr())); this.cycles += 4; break;
            case 0x13: this.opOra(this.readMemA(this.addrSrIndY())); this.cycles += 7; break;

            // EOR
            case 0x55: this.opEor(this.readMemA(this.addrDpX())); this.cycles += 4; break;
            case 0x59: this.opEor(this.readMemA(this.addrAbsY())); this.cycles += 4; break;
            case 0x4f: this.opEor(this.readMemA(this.addrLong())); this.cycles += 5; break;
            case 0x5f: this.opEor(this.readMemA(this.addrLongX())); this.cycles += 5; break;
            case 0x41: this.opEor(this.readMemA(this.addrDpXInd())); this.cycles += 6; break;
            case 0x52: this.opEor(this.readMemA(this.addrDpInd())); this.cycles += 5; break;
            case 0x51: this.opEor(this.readMemA(this.addrDpIndY())); this.cycles += 5; break;
            case 0x47: this.opEor(this.readMemA(this.addrDpIndLong())); this.cycles += 6; break;
            case 0x57: this.opEor(this.readMemA(this.addrDpIndLongY())); this.cycles += 6; break;
            case 0x43: this.opEor(this.readMemA(this.addrSr())); this.cycles += 4; break;
            case 0x53: this.opEor(this.readMemA(this.addrSrIndY())); this.cycles += 7; break;

            // ADC
            case 0x7f: this.opAdc(this.readMemA(this.addrLongX())); this.cycles += 5; break;
            case 0x61: this.opAdc(this.readMemA(this.addrDpXInd())); this.cycles += 6; break;
            case 0x72: this.opAdc(this.readMemA(this.addrDpInd())); this.cycles += 5; break;
            case 0x71: this.opAdc(this.readMemA(this.addrDpIndY())); this.cycles += 5; break;
            case 0x67: this.opAdc(this.readMemA(this.addrDpIndLong())); this.cycles += 6; break;
            case 0x77: this.opAdc(this.readMemA(this.addrDpIndLongY())); this.cycles += 6; break;
            case 0x63: this.opAdc(this.readMemA(this.addrSr())); this.cycles += 4; break;
            case 0x73: this.opAdc(this.readMemA(this.addrSrIndY())); this.cycles += 7; break;

            // SBC
            case 0xff: this.opSbc(this.readMemA(this.addrLongX())); this.cycles += 5; break;
            case 0xe1: this.opSbc(this.readMemA(this.addrDpXInd())); this.cycles += 6; break;
            case 0xf2: this.opSbc(this.readMemA(this.addrDpInd())); this.cycles += 5; break;
            case 0xf1: this.opSbc(this.readMemA(this.addrDpIndY())); this.cycles += 5; break;
            case 0xe7: this.opSbc(this.readMemA(this.addrDpIndLong())); this.cycles += 6; break;
            case 0xf7: this.opSbc(this.readMemA(this.addrDpIndLongY())); this.cycles += 6; break;
            case 0xe3: this.opSbc(this.readMemA(this.addrSr())); this.cycles += 4; break;
            case 0xf3: this.opSbc(this.readMemA(this.addrSrIndY())); this.cycles += 7; break;

            // --- BIT 残りモード ---
            case 0x34: this.opBit(this.readMemA(this.addrDpX())); this.cycles += 4; break;
            case 0x3c: this.opBit(this.readMemA(this.addrAbsX())); this.cycles += 4; break;

            // --- TRB / TSB (ビットテスト＆クリア/セット) ---
            case 0x14: this.opTrb(this.addrDp()); break;
            case 0x1c: this.opTrb(this.addrAbs()); break;
            case 0x04: this.opTsb(this.addrDp()); break;
            case 0x0c: this.opTsb(this.addrAbs()); break;

            // --- メモリ INC / DEC 残りモード ---
            case 0xf6: case 0xfe: { // INC dp,X / abs,X
                const addr = opcode === 0xf6 ? this.addrDpX() : this.addrAbsX();
                if (this.is8BitA) {
                    const val = (this.bus.read(addr) + 1) & 0xff;
                    this.bus.write(addr, val);
                    this.updateNZ8(val);
                } else {
                    const val = (this.read16(addr) + 1) & 0xffff;
                    this.write16(addr, val);
                    this.updateNZ16(val);
                }
                this.cycles += 6;
                break;
            }
            case 0xd6: case 0xde: { // DEC dp,X / abs,X
                const addr = opcode === 0xd6 ? this.addrDpX() : this.addrAbsX();
                if (this.is8BitA) {
                    const val = (this.bus.read(addr) - 1) & 0xff;
                    this.bus.write(addr, val);
                    this.updateNZ8(val);
                } else {
                    const val = (this.read16(addr) - 1) & 0xffff;
                    this.write16(addr, val);
                    this.updateNZ16(val);
                }
                this.cycles += 6;
                break;
            }
            // --- ソフトウェア割り込み / 停止 / 予約命令 ---
            case 0x00: { // BRK
                this.fetch8(); // シグネチャバイト読み飛ばし
                if (!this.e) this.push8(this.pbr);
                this.push16(this.pc);
                this.push8(this.p);
                this.p |= 0x04;
                this.p &= ~0x08;
                this.pbr = 0x00;
                this.pc = this.read16(this.e ? 0x00fffe : 0x00ffe6);
                this.cycles += 8;
                break;
            }
            case 0x02: { // COP
                this.fetch8();
                if (!this.e) this.push8(this.pbr);
                this.push16(this.pc);
                this.push8(this.p);
                this.p |= 0x04;
                this.p &= ~0x08;
                this.pbr = 0x00;
                this.pc = this.read16(this.e ? 0x00fff4 : 0x00ffe4);
                this.cycles += 8;
                break;
            }
            case 0x42: // WDM (2バイトNOP)
                this.fetch8();
                this.cycles += 2;
                break;
            case 0xdb: // STP (プロセッサ停止)
                this.waiting = true;
                this.cycles += 3;
                break;
            // --- メモリ ASL / LSR / ROL / ROR ---
            case 0x06: this.opAslMem(this.addrDp()); break;
            case 0x16: this.opAslMem(this.addrDpX()); break;
            case 0x0e: this.opAslMem(this.addrAbs()); break;
            case 0x1e: this.opAslMem(this.addrAbsX()); break;

            case 0x46: this.opLsrMem(this.addrDp()); break;
            case 0x56: this.opLsrMem(this.addrDpX()); break;
            case 0x4e: this.opLsrMem(this.addrAbs()); break;
            case 0x5e: this.opLsrMem(this.addrAbsX()); break;

            case 0x26: this.opRolMem(this.addrDp()); break;
            case 0x36: this.opRolMem(this.addrDpX()); break;
            case 0x2e: this.opRolMem(this.addrAbs()); break;
            case 0x3e: this.opRolMem(this.addrAbsX()); break;

            case 0x66: this.opRorMem(this.addrDp()); break;
            case 0x76: this.opRorMem(this.addrDpX()); break;
            case 0x6e: this.opRorMem(this.addrAbs()); break;
            case 0x7e: this.opRorMem(this.addrAbsX()); break;

            // --- ブロック転送 MVP (デクリメント転送) ---
            case 0x44: { // MVP dstBank, srcBank
                const dstBank = this.fetch8();
                const srcBank = this.fetch8();
                this.dbr = dstBank;
                const val = this.bus.read((srcBank << 16) | this.x);
                this.bus.write((dstBank << 16) | this.y, val);
                if (this.is8BitXY) {
                    this.x = (this.x - 1) & 0xff;
                    this.y = (this.y - 1) & 0xff;
                } else {
                    this.x = (this.x - 1) & 0xffff;
                    this.y = (this.y - 1) & 0xffff;
                }
                this.a = (this.a - 1) & 0xffff;
                if (this.a !== 0xffff) {
                    this.pc = (this.pc - 3) & 0xffff;
                }
                this.cycles += 7;
                break;
            }
            case 0x78: // SEI
                this.p |= 0x04;
                this.cycles += 2;
                break;
            default:
                throw new Error(
                    `Unimplemented opcode: 0x${opcode.toString(16).padStart(2, '0')} at $${this.pbr.toString(16)}:${((this.pc - 1) & 0xffff).toString(16)}`
                );
        }
    }
}