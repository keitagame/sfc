// ============================================================================
// SNES 特殊チップ (Co-processors) エミュレーション
// ============================================================================

function createSpecialChip(type, cart) {
    switch (type) {
        case 'dsp1':    return new ChipDSP1(cart);
        case 'cx4':     return new ChipCX4(cart);
        case 'obc1':    return new ChipOBC1(cart);
        case 'superfx': return new ChipSuperFX(cart);
        case 'sa1':     return new ChipSA1(cart);
        default:        return null;
    }
}

// ----------------------------------------------------------------------------
// 1. DSP-1 / DSP-1B (スーパーマリオカート, パイロットウイングス 等)
//    マッピング: LoROMならバンク $30-$3F/$B0-$BF の $8000-$FFFF ($8000=DR, $C000=SR)
//               HiROMならバンク $00-$1F/$80-$9F の $6000-$7FFF ($6000=DR, $7000=SR)
// ----------------------------------------------------------------------------
class ChipDSP1 {
    constructor(cart) {
        this.cart = cart;
        this.isHi = cart.isHiROM;
        this.reset();
    }

    reset() {
        this.sr = 0x0080; // RQM=1 (コマンド受付可能)
        this.cmd = 0;
        this.inBuf = new Int16Array(16);
        this.outBuf = new Int16Array(16);
        this.inCount = 0;
        this.inNeed = 0;
        this.outCount = 0;
        this.outIndex = 0;
        this.bytePhase = 0; // 0=下位バイト, 1=上位バイト
        this.tempWord = 0;

        // 回転行列 (3x3 固定小数点 Q1.15)
        this.m = [
            [0x7fff, 0, 0],
            [0, 0x7fff, 0],
            [0, 0, 0x7fff]
        ];
        this.centerX = 0; this.centerY = 0; this.centerZ = 0;
        this.viewerX = 0; this.viewerY = 0; this.viewerZ = 0;
        this.les = 0; this.aas = 0; this.azs = 0;
    }

    isMapped(bank, addr) {
        const b = bank & 0x7f;
        if (this.isHi) {
            return b <= 0x1f && addr >= 0x6000 && addr <= 0x7fff;
        }
        return b >= 0x30 && b <= 0x3f && addr >= 0x8000;
    }

    isStatusAddr(addr) {
        return this.isHi ? (addr >= 0x7000) : (addr >= 0xc000);
    }

    read(bank, addr) {
        if (!this.isMapped(bank, addr)) return undefined;
        if (this.isStatusAddr(addr)) {
            return (this.sr >> 8) & 0xff;
        }
        // DR (Data Register) 読み出し
        if (this.outIndex >= this.outCount) return 0xff;
        const word = this.outBuf[this.outIndex];
        if (this.bytePhase === 0) {
            this.bytePhase = 1;
            return word & 0xff;
        } else {
            this.bytePhase = 0;
            this.outIndex++;
            if (this.outIndex >= this.outCount) {
                this.sr = 0x0080; // 次のコマンド待機へ
            }
            return (word >> 8) & 0xff;
        }
    }

    write(bank, addr, val) {
        if (!this.isMapped(bank, addr)) return false;
        if (this.isStatusAddr(addr)) return true;

        if (this.inNeed === 0) {
            // 新規コマンド受信
            this.cmd = val & 0x7f;
            this.inCount = 0;
            this.bytePhase = 0;
            this.inNeed = this.getCommandInputLen(this.cmd);
            if (this.inNeed === 0) this.execCommand();
        } else {
            if (this.bytePhase === 0) {
                this.tempWord = val & 0xff;
                this.bytePhase = 1;
            } else {
                this.tempWord |= (val & 0xff) << 8;
                // 符号付き16bit化
                this.inBuf[this.inCount++] = (this.tempWord << 16) >> 16;
                this.bytePhase = 0;
                if (this.inCount >= this.inNeed) {
                    this.execCommand();
                    this.inNeed = 0;
                }
            }
        }
        return true;
    }

    getCommandInputLen(cmd) {
        const table = {
            0x00: 2, // Multiply
            0x01: 4, // Attitude (姿勢行列生成)
            0x02: 7, // Parameter (投影パラメータ設定)
            0x04: 2, // Triangle (sin/cos)
            0x06: 3, // Project (3D->2D投影)
            0x08: 3, // Vector Size
            0x0a: 1, // Raster
            0x0c: 3, // Rotate (2D回転)
            0x0d: 3, // Target
            0x0e: 2, // Coordinate
            0x10: 2, // Inverse
            0x11: 4, // Attitude B
            0x14: 3, // Gyrate (3Dベクトル回転)
            0x1c: 3, // Rotate 3D
            0x21: 4, // Attitude C
            0x28: 3, // Vector Abs
        };
        return table[cmd] ?? 0;
    }

    pushOut(...words) {
        this.outCount = words.length;
        this.outIndex = 0;
        this.bytePhase = 0;
        for (let i = 0; i < words.length; i++) {
            this.outBuf[i] = words[i] & 0xffff;
        }
        this.sr = 0x0080;
    }

    execCommand() {
        const I = this.inBuf;
        const rad = (ang) => (ang / 32768) * Math.PI;
        const q15 = (f) => Math.max(-32768, Math.min(32767, Math.round(f * 32767)));

        switch (this.cmd) {
            case 0x00: { // 16bit固定小数点乗算
                const res = (I[0] * I[1]) >> 15;
                this.pushOut(res);
                break;
            }
            case 0x04: { // sin / cos
                const a = rad(I[1]);
                this.pushOut(q15(Math.sin(a) * (I[0] / 32768)), q15(Math.cos(a) * (I[0] / 32768)));
                break;
            }
            case 0x0c: { // 2D回転
                const a = rad(I[0]);
                const s = Math.sin(a), c = Math.cos(a);
                const x = Math.round(I[1] * c - I[2] * s);
                const y = Math.round(I[1] * s + I[2] * c);
                this.pushOut(x, y);
                break;
            }
            case 0x08: case 0x28: { // ベクトル長
                const len = Math.round(Math.hypot(I[0], I[1], I[2]));
                this.pushOut(len);
                break;
            }
            case 0x10: { // 逆数 (1 / a * 2^b)
                const a = I[0] || 1;
                const shift = I[1];
                const val = Math.round((1 << (15 + shift)) / a);
                this.pushOut(val & 0xffff, (val >> 16) & 0xffff);
                break;
            }
            case 0x02: { // 投影パラメータ (マリオカート等の地面描画用)
                this.viewerX = I[0]; this.viewerY = I[1]; this.viewerZ = I[2];
                this.centerX = I[3]; this.centerY = I[4];
                this.aas = I[5]; this.azs = I[6];
                this.pushOut(0, 0, 0, 0);
                break;
            }
            case 0x06: { // 3D座標をスクリーン座標へ投影
                const dx = I[0] - this.viewerX;
                const dy = I[1] - this.viewerY;
                const dz = (I[2] - this.viewerZ) || 1;
                const sx = Math.round((dx * 256) / dz);
                const sy = Math.round((dy * 256) / dz);
                this.pushOut(sx, sy, dz);
                break;
            }
            case 0x01: case 0x11: case 0x21: { // 姿勢行列 (Z-Y-Xオイラー角)
                const s = I[0] / 32768;
                const ax = rad(I[1]), ay = rad(I[2]), az = rad(I[3]);
                const cx = Math.cos(ax), sx = Math.sin(ax);
                const cy = Math.cos(ay), sy = Math.sin(ay);
                const cz = Math.cos(az), sz = Math.sin(az);
                this.m = [
                    [q15(s * cy * cz), q15(s * (sx * sy * cz - cx * sz)), q15(s * (cx * sy * cz + sx * sz))],
                    [q15(s * cy * sz), q15(s * (sx * sy * sz + cx * cz)), q15(s * (cx * sy * sz - sx * cz))],
                    [q15(-s * sy),     q15(s * sx * cy),                  q15(s * cx * cy)]
                ];
                this.outCount = 0;
                this.sr = 0x0080;
                break;
            }
            case 0x14: case 0x1c: { // 姿勢行列による3Dベクトル回転
                const x = (this.m[0][0] * I[0] + this.m[0][1] * I[1] + this.m[0][2] * I[2]) >> 15;
                const y = (this.m[1][0] * I[0] + this.m[1][1] * I[1] + this.m[1][2] * I[2]) >> 15;
                const z = (this.m[2][0] * I[0] + this.m[2][1] * I[1] + this.m[2][2] * I[2]) >> 15;
                this.pushOut(x, y, z);
                break;
            }
            default:
                this.outCount = 0;
                this.sr = 0x0080;
                break;
        }
    }
}

// ----------------------------------------------------------------------------
// 2. CX4 (ロックマンX2 / ロックマンX3)
//    マッピング: バンク $00-$3F/$80-$BF の $6000-$7FFF
//                $6000-$6FFF: 3KB 内蔵RAM, $7F40-$7FFF: レジスタ
// ----------------------------------------------------------------------------
class ChipCX4 {
    constructor(cart) {
        this.cart = cart;
        this.ram = new Uint8Array(0x1000);
        this.regs = new Uint8Array(0x100);
        this.reset();
    }

    reset() {
        this.ram.fill(0);
        this.regs.fill(0);
    }

    isMapped(bank, addr) {
        return (bank & 0x7f) <= 0x3f && addr >= 0x6000 && addr <= 0x7fff;
    }

    read(bank, addr) {
        if (!this.isMapped(bank, addr)) return undefined;
        if (addr < 0x7000) return this.ram[addr & 0x0fff];
        if (addr >= 0x7f00) {
            // $7F5E: ステータスフラグ (bit6=Busy, 常に0=完了済み)
            if (addr === 0x7f5e) return 0x00;
            return this.regs[addr & 0xff];
        }
        return 0x00;
    }

    write(bank, addr, val) {
        if (!this.isMapped(bank, addr)) return false;
        val &= 0xff;
        if (addr < 0x7000) {
            this.ram[addr & 0x0fff] = val;
            return true;
        }
        if (addr >= 0x7f00) {
            const r = addr & 0xff;
            this.regs[r] = val;
            // $7F47: DMAトリガ / $7F4F: コマンド実行トリガ
            if (r === 0x47) this.execDma();
            if (r === 0x4f) this.execCommand(val);
        }
        return true;
    }

    execDma() {
        const src = this.regs[0x40] | (this.regs[0x41] << 8) | (this.regs[0x42] << 16);
        const len = this.regs[0x43] | (this.regs[0x44] << 8);
        const dst = (this.regs[0x45] | (this.regs[0x46] << 8)) & 0x0fff;
        for (let i = 0; i < len; i++) {
            const b = this.cart.read((src >> 16) & 0xff, (src + i) & 0xffff, 0) ?? 0;
            this.ram[(dst + i) & 0x0fff] = b;
        }
    }

    execCommand(cmd) {
        const s16 = (off) => ((this.regs[off] | (this.regs[off + 1] << 8)) << 16) >> 16;
        const w24 = (off, v) => {
            this.regs[off] = v & 0xff;
            this.regs[off + 1] = (v >> 8) & 0xff;
            this.regs[off + 2] = (v >> 16) & 0xff;
        };

        switch (cmd) {
            case 0x00: // スプライトOAM構築 (サブコマンドは $7F4D)
                this.buildOam(this.regs[0x4d]);
                break;
            case 0x10: // atan(y / x)
                w24(0x80, Math.round(Math.atan2(s16(0x83), s16(0x80)) * (256 / Math.PI)) & 0x1ff);
                break;
            case 0x13: // 24bit 乗算
                w24(0x80, s16(0x80) * s16(0x83));
                break;
            case 0x15: // Pythagoras: sqrt(x^2 + y^2)
                w24(0x80, Math.round(Math.hypot(s16(0x80), s16(0x83))));
                break;
            case 0x1f: { // sin / cos
                const ang = (this.regs[0x80] / 256) * Math.PI;
                w24(0x83, Math.round(Math.cos(ang) * 0x10000));
                w24(0x86, Math.round(Math.sin(ang) * 0x10000));
                break;
            }
            case 0x22: { // 3D座標回転 & 投影
                const x = s16(0x80), y = s16(0x83), z = s16(0x86);
                const ax = (this.regs[0x89] / 256) * Math.PI;
                const ay = (this.regs[0x8a] / 256) * Math.PI;
                const az = (this.regs[0x8b] / 256) * Math.PI;
                // Y -> X -> Z 回転
                const x1 = x * Math.cos(ay) + z * Math.sin(ay);
                const z1 = -x * Math.sin(ay) + z * Math.cos(ay);
                const y2 = y * Math.cos(ax) - z1 * Math.sin(ax);
                const z2 = y * Math.sin(ax) + z1 * Math.cos(ax);
                const x3 = x1 * Math.cos(az) - y2 * Math.sin(az);
                const y3 = x1 * Math.sin(az) + y2 * Math.cos(az);
                const scale = (this.regs[0x90] | (this.regs[0x91] << 8)) || 256;
                const dist = (z2 + scale) || 1;
                w24(0x80, Math.round((x3 * scale) / dist));
                w24(0x83, Math.round((y3 * scale) / dist));
                break;
            }
        }
    }

    buildOam(sub) {
        // CX4 RAM内のスプライトリスト($0220〜)をSNES OAM形式($0000〜$021F)へ展開
        if (sub !== 0x00) return;
        const count = this.ram[0x0620];
        let oamIdx = 0;
        for (let i = 0; i < count && oamIdx < 128; i++) {
            const base = 0x0220 + i * 16;
            const x = (this.ram[base] | (this.ram[base + 1] << 8));
            const y = this.ram[base + 2];
            const tile = this.ram[base + 4];
            const attr = this.ram[base + 5];
            const dst = oamIdx * 4;
            this.ram[dst] = x & 0xff;
            this.ram[dst + 1] = y;
            this.ram[dst + 2] = tile;
            this.ram[dst + 3] = attr;
            const hiByte = 0x0200 + (oamIdx >> 2);
            const shift = (oamIdx & 3) * 2;
            const ext = ((x >> 8) & 1) | ((this.ram[base + 6] & 1) << 1);
            this.ram[hiByte] = (this.ram[hiByte] & ~(3 << shift)) | (ext << shift);
            oamIdx++;
        }
    }
}

// ----------------------------------------------------------------------------
// 3. OBC1 (メタルコンバット)
//    マッピング: バンク $00-$3F/$80-$BF の $6000-$7FFF ($7FF0-$7FF7 が制御レジスタ)
// ----------------------------------------------------------------------------
class ChipOBC1 {
    constructor(cart) {
        this.cart = cart;
        this.ram = new Uint8Array(0x2000);
        this.reset();
    }

    reset() {
        this.ram.fill(0);
        this.basePtr = 0x1800; // $7FF5: bit0=0なら$1800, 1なら$1C00
        this.objIndex = 0;     // $7FF6: 0..127
    }

    isMapped(bank, addr) {
        return (bank & 0x7f) <= 0x3f && addr >= 0x6000 && addr <= 0x7fff;
    }

    read(bank, addr) {
        if (!this.isMapped(bank, addr)) return undefined;
        const off = addr & 0x1fff;
        if (off >= 0x1ff0 && off <= 0x1ff4) {
            const sub = off - 0x1ff0;
            if (sub < 4) return this.ram[this.basePtr + this.objIndex * 4 + sub];
            const shift = (this.objIndex & 3) * 2;
            return (this.ram[this.basePtr + 0x200 + (this.objIndex >> 2)] >> shift) & 0x03;
        }
        return this.ram[off];
    }

    write(bank, addr, val) {
        if (!this.isMapped(bank, addr)) return false;
        const off = addr & 0x1fff;
        val &= 0xff;
        if (off >= 0x1ff0 && off <= 0x1ff7) {
            if (off === 0x1ff5) this.basePtr = (val & 1) ? 0x1c00 : 0x1800;
            else if (off === 0x1ff6) this.objIndex = val & 0x7f;
            else if (off < 0x1ff4) {
                this.ram[this.basePtr + this.objIndex * 4 + (off - 0x1ff0)] = val;
            } else if (off === 0x1ff4) {
                const hi = this.basePtr + 0x200 + (this.objIndex >> 2);
                const shift = (this.objIndex & 3) * 2;
                this.ram[hi] = (this.ram[hi] & ~(0x03 << shift)) | ((val & 0x03) << shift);
            }
        }
        this.ram[off] = val;
        return true;
    }
}

// ----------------------------------------------------------------------------
// 4. SuperFX (GSU-1 / GSU-2) 骨格 & RAMマッピング
//    (スターフォックス, ヨッシーアイランド, ワイルドトラックス 等)
// ----------------------------------------------------------------------------
class ChipSuperFX {
    constructor(cart) {
        this.cart = cart;
        this.ram = new Uint8Array(0x20000); // 最大128KB Game Pak RAM
        this.regs = new Uint8Array(0x100);
        this.reset();
    }

    reset() {
        this.ram.fill(0);
        this.regs.fill(0);
        this.sfr = 0x0000; // Status/Flag Register ($3030-$3031)
    }

    read(bank, addr) {
        const b = bank & 0x7f;
        // GSU I/O レジスタ ($00-$3F / $80-$BF : $3000-$32FF)
        if (b <= 0x3f && addr >= 0x3000 && addr <= 0x32ff) {
            if (addr === 0x3030) return this.sfr & 0xff;
            if (addr === 0x3031) {
                const v = (this.sfr >> 8) & 0xff;
                this.sfr &= ~0x8000; // IRQフラグクリア
                return v;
            }
            return this.regs[addr & 0xff];
        }
        // Game Pak RAM ($6000-$7FFF ミラー / $70-$71 バンク)
        if (b <= 0x3f && addr >= 0x6000 && addr <= 0x7fff) {
            return this.ram[addr & 0x1fff];
        }
        if (bank === 0x70 || bank === 0x71) {
            return this.ram[((bank - 0x70) << 16) | addr];
        }
        // SuperFX ROM マッピング ($00-$3F: LoROM配置 / $40-$5F: リニア配置)
        if (b >= 0x40 && b <= 0x5f) {
            const lin = ((b - 0x40) << 16) | addr;
            return this.cart.rom[lin % this.cart.rom.length];
        }
        return undefined;
    }

    write(bank, addr, val) {
        const b = bank & 0x7f;
        val &= 0xff;
        if (b <= 0x3f && addr >= 0x3000 && addr <= 0x32ff) {
            this.regs[addr & 0xff] = val;
            if (addr === 0x3030) this.sfr = (this.sfr & 0xff00) | val;
            if (addr === 0x301f) this.sfr |= 0x0020; // R15書き込みでGOフラグセット
            return true;
        }
        if (b <= 0x3f && addr >= 0x6000 && addr <= 0x7fff) {
            this.ram[addr & 0x1fff] = val;
            return true;
        }
        if (bank === 0x70 || bank === 0x71) {
            this.ram[((bank - 0x70) << 16) | addr] = val;
            return true;
        }
        return false;
    }

    step(cpuCycles) {
        if ((this.sfr & 0x0020) === 0) return;
        // ここにGSU RISC命令実行ループを実装（STOP命令 0x00 で sfr &= ~0x0020; sfr |= 0x8000）
    }
}

// ----------------------------------------------------------------------------
// 5. SA-1 骨格 & バンクマッピング / ハードウェア乗除算
//    (スーパーマリオRPG, 星のカービィSDX, ダービースタリオン96 等)
// ----------------------------------------------------------------------------
class ChipSA1 {
    constructor(cart) {
        this.cart = cart;
        this.iram = new Uint8Array(0x800);  // 2KB I-RAM
        this.bwram = new Uint8Array(0x40000); // 最大256KB BW-RAM
        this.regs = new Uint8Array(0x200);
        this.reset();
    }

    reset() {
        this.iram.fill(0);
        this.regs.fill(0);
        // スーパーバンク初期値 ($C0-$FF -> ROMブロック 0,1,2,3)
        this.banks = [0, 1, 2, 3];
        this.mathMode = 0;
        this.ma = 0; this.mb = 0;
        this.mr = 0n;
    }

    read(bank, addr) {
        const b = bank & 0x7f;
        // SA-1 制御レジスタ ($2200-$23FF)
        if (b <= 0x3f && addr >= 0x2200 && addr <= 0x23ff) {
            const off = addr - 0x2200;
            // 演算結果レジスタ ($2306-$230A)
            if (off >= 0x106 && off <= 0x10a) {
                return Number((this.mr >> BigInt((off - 0x106) * 8)) & 0xffn);
            }
            return this.regs[off];
        }
        // I-RAM ($3000-$37FF)
        if (b <= 0x3f && addr >= 0x3000 && addr <= 0x37ff) {
            return this.iram[addr & 0x07ff];
        }
        // BW-RAM ($6000-$7FFF ウィンドウ / $40-$4F リニア)
        if (b <= 0x3f && addr >= 0x6000 && addr <= 0x7fff) {
            const bm = this.regs[0x24] & 0x1f;
            return this.bwram[((bm << 13) | (addr & 0x1fff)) & 0x3ffff];
        }
        if (bank >= 0x40 && bank <= 0x4f) {
            return this.bwram[(((bank - 0x40) << 16) | addr) & 0x3ffff];
        }
        // スーパーバンク対応ROM ($C0-$FF)
        if (bank >= 0xc0) {
            const slot = (bank - 0xc0) >> 4;
            const blk = this.banks[slot] & 0x07;
            const lin = (blk << 20) | (((bank & 0x0f) << 16) | addr);
            return this.cart.rom[lin % this.cart.rom.length];
        }
        return undefined;
    }

    write(bank, addr, val) {
        const b = bank & 0x7f;
        val &= 0xff;
        if (b <= 0x3f && addr >= 0x2200 && addr <= 0x23ff) {
            const off = addr - 0x2200;
            this.regs[off] = val;
            if (off >= 0x20 && off <= 0x23) this.banks[off - 0x20] = val;
            // 算術演算ユニット ($2250-$2254)
            if (off === 0x50) { this.mathMode = val & 3; if (this.mathMode === 2) this.mr = 0n; }
            if (off === 0x51) this.ma = (this.ma & 0xff00) | val;
            if (off === 0x52) this.ma = (this.ma & 0x00ff) | (val << 8);
            if (off === 0x53) this.mb = (this.mb & 0xff00) | val;
            if (off === 0x54) {
                this.mb = (this.mb & 0x00ff) | (val << 8);
                this.execMath();
            }
            return true;
        }
        if (b <= 0x3f && addr >= 0x3000 && addr <= 0x37ff) {
            this.iram[addr & 0x07ff] = val;
            return true;
        }
        if (b <= 0x3f && addr >= 0x6000 && addr <= 0x7fff) {
            const bm = this.regs[0x24] & 0x1f;
            this.bwram[((bm << 13) | (addr & 0x1fff)) & 0x3ffff] = val;
            return true;
        }
        if (bank >= 0x40 && bank <= 0x4f) {
            this.bwram[(((bank - 0x40) << 16) | addr) & 0x3ffff] = val;
            return true;
        }
        return false;
    }

    execMath() {
        const a = BigInt((this.ma << 16) >> 16);
        const b = BigInt((this.mb << 16) >> 16);
        if (this.mathMode === 0) {
            this.mr = (a * b) & 0xffffffffffn;
        } else if (this.mathMode === 1) {
            const ub = BigInt(this.mb);
            if (ub === 0n) this.mr = 0n;
            else this.mr = ((a / ub) & 0xffffn) | (((a % ub) & 0xffffn) << 16n);
        } else if (this.mathMode === 2) {
            this.mr = (this.mr + a * b) & 0xffffffffffn;
        }
    }

    step(cpuCycles) {
        // SA-1 側 65816 CPU (10.74MHz) を動かす場合はここに secondCpu.step() を追加
    }
}