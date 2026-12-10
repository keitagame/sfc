class ppu {
    constructor() {
        this.vram = new Uint16Array(0x8000);
        this.cgram = new Uint16Array(0x100);
        this.oam = new Uint8Array(0x220);

        this.frameBuffer = new Uint8ClampedArray(256 * 224 * 4);
        this.inidisp = 0x80;
        this.bgmode = 0x00;
        this.vmain = 0x00;
        this.vmadd = 0x0000;
        this.vramReadBuf = 0x0000;

        // CGRAM
        this.cgadd = 0x00;
        this.cgaddHigh = false;
        this.cgLatch = 0x00;

        // OAM (スプライト)
        this.oamadd = 0x0000;
        this.oamReload = 0x0000;
        this.oamLatch = 0x00;
        this.obsel = 0x00; // $2101 (スプライトサイズ & VRAMベース)

        // BG設定
        this.bgsc = new Uint8Array(4);
        this.bgnba = new Uint16Array(4);
        this.bghofs = new Uint16Array(4);
        this.bgvofs = new Uint16Array(4);
        this.bgOfsLatch = 0x00;
        this.mosaic = 0x00;      // $2106
        this.setini = 0x00;      // $2133
        this.oamRot = false;     // $2103 bit7 (OAM優先順位ローテーション)
        this.rangeOver = false;  // $213E bit6
        this.tm = 0x00;
        this.ts = 0x00;          // $212D サブスクリーン
        this.tmw = 0x00;         // $212E メイン側ウィンドウ有効
        this.tsw = 0x00;         // $212F サブ側ウィンドウ有効
        this.bgmodeRaw = 0x00;   // $2105 全ビット (タイルサイズ/BG3優先)

        // ウィンドウ ($2123-$212B)
        this.wsel = new Uint8Array(3);
        this.wh = new Uint8Array(4);
        this.wbglog = 0x00;
        this.wobjlog = 0x00;

        // カラー演算 ($2130-$2132)
        this.cgwsel = 0x00;
        this.cgadsub = 0x00;
        this.fixR = 0; this.fixG = 0; this.fixB = 0;

        // Mode 7 ($211A-$2120, $210D/$210E)
        this.m7sel = 0;
        this.m7b16 = 0; this.m7c = 0; this.m7d = 0;
        this.m7x = 0; this.m7y = 0;
        this.m7hofs = 0; this.m7vofs = 0;

        // ライン描画用バッファ
        this.bgCol = [0, 1, 2, 3].map(() => new Uint16Array(256));
        this.bgPri = [0, 1, 2, 3].map(() => new Int8Array(256));
        this.objCol = new Uint16Array(256);
        this.objPri = new Int8Array(256);
        this.objMath = new Uint8Array(256);
        this.win = [0, 1, 2, 3, 4, 5].map(() => new Uint8Array(256));
        this.mainCol = new Uint16Array(256);
        this.mainLay = new Uint8Array(256);
        this.mainObjOk = new Uint8Array(256);
        this.subCol = new Uint16Array(256);
        this.subLay = new Uint8Array(256);
        this.subObjOk = new Uint8Array(256);

        // ハードウェア乗算 ($211B, $211C -> $2134-$2136)
        this.m7a = 0x0000;
        this.m7b = 0x00;
        this.m7Latch = 0x00;
        this.mpyResult = 0;

        // H/Vカウンタ・タイミング
        this.scanline = 0;
        this.hDot = 0;
        this.latchedH = 0;
        this.latchedV = 0;
        this.ophctHigh = false;
        this.opvctHigh = false;
        this.stat78 = 0x01;
        this.inVblank = false;
        this.nmiPending = false;
    }

    reset() {
        this.vram.fill(0);
        this.cgram.fill(0);
        this.oam.fill(0);
        this.inidisp = 0x80;
        this.bgmode = 0x00;
        this.vmain = 0x00;
        this.vmadd = 0x0000;
        this.cgadd = 0x00;
        this.cgaddHigh = false;
        this.oamadd = 0x0000;
        this.oamReload = 0x0000;
        this.obsel = 0x00;
        this.bgsc.fill(0);
        this.bgnba.fill(0);
        this.bghofs.fill(0);
        this.bgvofs.fill(0);
        this.tm = 0x00;
        this.ts = 0x00; this.tmw = 0x00; this.tsw = 0x00;
        this.bgmodeRaw = 0x00;
        this.wsel.fill(0); this.wh.fill(0); this.wbglog = 0; this.wobjlog = 0;
        this.cgwsel = 0; this.cgadsub = 0; this.fixR = this.fixG = this.fixB = 0;
        this.m7sel = 0;
        this.m7Latch = 0; this.bgOfsLatch = 0;
        this.mosaic = 0; this.setini = 0; this.oamRot = false; this.rangeOver = false;
        this.mpyResult = 0;
        this.scanline = 0;
        this.hDot = 0;
        this.inVblank = false;
        this.nmiPending = false;
    }

    read(reg) {
        switch (reg) {
            case 0x34: return this.mpyResult & 0xff;
            case 0x35: return (this.mpyResult >> 8) & 0xff;
            case 0x36: return (this.mpyResult >> 16) & 0xff;
            case 0x37: // SLHV (H/Vカウンタラッチ)
                this.latchedH = this.hDot & 0x01ff;
                this.latchedV = this.scanline & 0x01ff;
                this.stat78 |= 0x40;
                return undefined;
            case 0x38: { // RDOAM
                const val = this.oam[this.oamadd % 0x220];
                this.oamadd = (this.oamadd + 1) & 0x3ff;
                return val;
            }
            case 0x39: {
                const val = this.vramReadBuf & 0xff;
                if ((this.vmain & 0x80) === 0) {
                    this.vramReadBuf = this.vram[this.vramAddr()];
                    this.incrementVramAddr();
                }
                return val;
            }
            case 0x3a: {
                const val = (this.vramReadBuf >> 8) & 0xff;
                if ((this.vmain & 0x80) !== 0) {
                    this.vramReadBuf = this.vram[this.vramAddr()];
                    this.incrementVramAddr();
                }
                return val;
            }
            case 0x3b: { // RDCGRAM
                const word = this.cgram[this.cgadd];
                if (!this.cgaddHigh) {
                    this.cgaddHigh = true;
                    return word & 0xff;
                } else {
                    this.cgaddHigh = false;
                    this.cgadd = (this.cgadd + 1) & 0xff;
                    return (word >> 8) & 0x7f;
                }
            }
            case 0x3c: { // OPHCT
                const val = this.ophctHigh ? ((this.latchedH >> 8) & 0x01) : (this.latchedH & 0xff);
                this.ophctHigh = !this.ophctHigh;
                return val;
            }
            case 0x3d: { // OPVCT
                const val = this.opvctHigh ? ((this.latchedV >> 8) & 0x01) : (this.latchedV & 0xff);
                this.opvctHigh = !this.opvctHigh;
                return val;
            }
            case 0x3e: return 0x01 | (this.rangeOver ? 0x40 : 0);
            case 0x3f: {
                const val = this.stat78;
                this.stat78 &= ~0x40;
                this.ophctHigh = false;
                this.opvctHigh = false;
                return val;
            }
            default: return undefined;
        }
    }

    write(reg, value) {
        switch (reg) {
            case 0x00: this.inidisp = value; break;
            case 0x01: this.obsel = value; break;
            case 0x02: // OAMADDL
                this.oamReload = (this.oamReload & 0x0100) | value;
                this.oamadd = (this.oamReload << 1) & 0x3ff;
                break;
            case 0x03: // OAMADDH
                this.oamReload = (this.oamReload & 0x00ff) | ((value & 0x01) << 8);
                this.oamRot = (value & 0x80) !== 0;
                this.oamadd = (this.oamReload << 1) & 0x3ff;
                break;
            case 0x04: { // OAMDATA
                if (this.oamadd < 0x200) {
                    if ((this.oamadd & 1) === 0) {
                        this.oamLatch = value;
                    } else {
                        this.oam[this.oamadd - 1] = this.oamLatch;
                        this.oam[this.oamadd] = value;
                    }
                } else {
                    this.oam[0x200 + (this.oamadd & 0x1f)] = value;
                }
                this.oamadd = (this.oamadd + 1) & 0x3ff;
                break;
            }
            case 0x05: this.bgmodeRaw = value; this.bgmode = value & 0x07; break;
            case 0x06: this.mosaic = value; break;

            case 0x07: case 0x08: case 0x09: case 0x0a:
                this.bgsc[reg - 0x07] = value;
                break;
            case 0x0b:
                this.bgnba[0] = (value & 0x0f) << 12;
                this.bgnba[1] = ((value >> 4) & 0x0f) << 12;
                break;
            case 0x0c:
                this.bgnba[2] = (value & 0x0f) << 12;
                this.bgnba[3] = ((value >> 4) & 0x0f) << 12;
                break;

            case 0x0d: case 0x0f: case 0x11: case 0x13: {
                const bg = (reg - 0x0d) >> 1;
                this.bghofs[bg] = ((value << 8) | (this.bgOfsLatch & ~7) | ((this.bghofs[bg] >> 8) & 7)) & 0x1fff;
                this.bgOfsLatch = value;
                if (bg === 0) { this.m7hofs = ((value << 8) | this.m7Latch) & 0x1fff; this.m7Latch = value; }
                break;
            }
            case 0x0e: case 0x10: case 0x12: case 0x14: {
                const bg = (reg - 0x0e) >> 1;
                this.bgvofs[bg] = ((value << 8) | this.bgOfsLatch) & 0x03ff;
                this.bgOfsLatch = value;
                if (bg === 0) { this.m7vofs = ((value << 8) | this.m7Latch) & 0x1fff; this.m7Latch = value; }
                break;
            }

            case 0x15: this.vmain = value; break;
            case 0x16:
                this.vmadd = (this.vmadd & 0xff00) | value;
                this.vramReadBuf = this.vram[this.vramAddr()];
                break;
            case 0x17:
                this.vmadd = (this.vmadd & 0x00ff) | (value << 8);
                this.vramReadBuf = this.vram[this.vramAddr()];
                break;
            case 0x18:
                this.vram[this.vramAddr()] = (this.vram[this.vramAddr()] & 0xff00) | value;
                if ((this.vmain & 0x80) === 0) this.incrementVramAddr();
                break;
            case 0x19:
                this.vram[this.vramAddr()] = (this.vram[this.vramAddr()] & 0x00ff) | (value << 8);
                if ((this.vmain & 0x80) !== 0) this.incrementVramAddr();
                break;

            // Mode 7
            case 0x1a: this.m7sel = value; break;
            case 0x1b:
                this.m7a = ((value << 8) | this.m7Latch) & 0xffff;
                this.m7Latch = value;
                this.updateMultiply();
                break;
            case 0x1c:
                this.m7b16 = ((value << 8) | this.m7Latch) & 0xffff;
                this.m7b = value;
                this.m7Latch = value;
                this.updateMultiply();
                break;
            case 0x1d: this.m7c = ((value << 8) | this.m7Latch) & 0xffff; this.m7Latch = value; break;
            case 0x1e: this.m7d = ((value << 8) | this.m7Latch) & 0xffff; this.m7Latch = value; break;
            case 0x1f: this.m7x = ((value << 8) | this.m7Latch) & 0x1fff; this.m7Latch = value; break;
            case 0x20: this.m7y = ((value << 8) | this.m7Latch) & 0x1fff; this.m7Latch = value; break;

            case 0x21:
                this.cgadd = value;
                this.cgaddHigh = false;
                break;
            case 0x22:
                if (!this.cgaddHigh) {
                    this.cgLatch = value;
                    this.cgaddHigh = true;
                } else {
                    this.cgram[this.cgadd] = ((value & 0x7f) << 8) | this.cgLatch;
                    this.cgadd = (this.cgadd + 1) & 0xff;
                    this.cgaddHigh = false;
                }
                break;

            case 0x23: case 0x24: case 0x25: this.wsel[reg - 0x23] = value; break;
            case 0x26: case 0x27: case 0x28: case 0x29: this.wh[reg - 0x26] = value; break;
            case 0x2a: this.wbglog = value; break;
            case 0x2b: this.wobjlog = value; break;
            case 0x2c: this.tm = value; break;
            case 0x2d: this.ts = value; break;
            case 0x2e: this.tmw = value; break;
            case 0x2f: this.tsw = value; break;
            case 0x30: this.cgwsel = value; break;
            case 0x31: this.cgadsub = value; break;
            case 0x32:
                if (value & 0x20) this.fixR = value & 0x1f;
                if (value & 0x40) this.fixG = value & 0x1f;
                if (value & 0x80) this.fixB = value & 0x1f;
                break;
            case 0x33: this.setini = value; break;
        }
    }

    vramAddr() {
        let a = this.vmadd;
        switch ((this.vmain >> 2) & 3) {
            case 1: a = (a & 0xff00) | ((a & 0x1f) << 3) | ((a >> 5) & 7); break;
            case 2: a = (a & 0xfe00) | ((a & 0x3f) << 3) | ((a >> 6) & 7); break;
            case 3: a = (a & 0xfc00) | ((a & 0x7f) << 3) | ((a >> 7) & 7); break;
        }
        return a & 0x7fff;
    }

    updateMultiply() {
        const s16 = (this.m7a << 16) >> 16;
        const s8 = (this.m7b << 24) >> 24;
        this.mpyResult = (s16 * s8) & 0xffffff;
    }

    incrementVramAddr() {
        const stepMap = [1, 32, 128, 128];
        const step = stepMap[this.vmain & 0x03];
        this.vmadd = (this.vmadd + step) & 0xffff;
    }

    stepScanline() {
        if (this.scanline >= 1 && this.scanline <= 224) {
            this.renderLine(this.scanline - 1);
        }

        this.scanline++;

        if (this.scanline === 225) {
            this.inVblank = true;
            this.nmiPending = true;
            this.oamadd = (this.oamReload << 1) & 0x3ff;
        }

        if (this.scanline >= 262) {
            this.scanline = 0;
            this.inVblank = false;
            this.nmiPending = false;
            this.rangeOver = false;
            return true;
        }

        return false;
    }

    // ------------------------------------------------------------------
    // 描画
    // ------------------------------------------------------------------
    writePixel(idx, bgr15, brightness) {
        const r5 = bgr15 & 0x1f;
        const g5 = (bgr15 >> 5) & 0x1f;
        const b5 = (bgr15 >> 10) & 0x1f;
        const scale = brightness / 15;
        const fb = this.frameBuffer;
        fb[idx]     = Math.round(((r5 << 3) | (r5 >> 2)) * scale);
        fb[idx + 1] = Math.round(((g5 << 3) | (g5 >> 2)) * scale);
        fb[idx + 2] = Math.round(((b5 << 3) | (b5 >> 2)) * scale);
        fb[idx + 3] = 255;
    }

    // [layer, priority] を手前から奥の順に。layer 0-3=BG1-4, 4=OBJ
    getOrder(mode) {
        switch (mode) {
            case 0: return [[4,3],[0,1],[1,1],[4,2],[0,0],[1,0],[4,1],[2,1],[3,1],[4,0],[2,0],[3,0]];
            case 1: {
                const o = [[4,3],[0,1],[1,1],[4,2],[0,0],[1,0],[4,1],[2,1],[4,0],[2,0]];
                if (this.bgmodeRaw & 0x08) o.unshift([2,1]);
                return o;
            }
            case 6: return [[4,3],[0,1],[4,2],[4,1],[0,0],[4,0]];
            case 7: return (this.setini & 0x40)
                ? [[4,3],[4,2],[1,1],[4,1],[0,0],[4,0],[1,0]]   // EXTBG: BG2はピクセルbit7で優先度
                : [[4,3],[4,2],[4,1],[0,0],[4,0]];
            default: return [[4,3],[0,1],[4,2],[1,1],[4,1],[0,0],[4,0],[1,0]]; // 2,3,4,5
        }
    }

    // layer: 0-3 BG, 4 OBJ, 5 カラーウィンドウ。結果 win[layer][x]=1 でマスク(内側)
    calcWindows() {
        const wh = this.wh;
        for (let L = 0; L < 6; L++) {
            const w = this.win[L];
            let nib, logic;
            if (L < 2) nib = (this.wsel[0] >> (L * 4)) & 15;
            else if (L < 4) nib = (this.wsel[1] >> ((L - 2) * 4)) & 15;
            else if (L === 4) nib = this.wsel[2] & 15;
            else nib = (this.wsel[2] >> 4) & 15;
            if (L < 4) logic = (this.wbglog >> (L * 2)) & 3;
            else if (L === 4) logic = this.wobjlog & 3;
            else logic = (this.wobjlog >> 2) & 3;

            const e1 = (nib & 2) !== 0, e2 = (nib & 8) !== 0;
            if (!e1 && !e2) { w.fill(0); continue; }
            for (let x = 0; x < 256; x++) {
                let a = false, b = false, r;
                if (e1) { a = x >= wh[0] && x <= wh[1]; if (nib & 1) a = !a; }
                if (e2) { b = x >= wh[2] && x <= wh[3]; if (nib & 4) b = !b; }
                if (e1 && e2) {
                    switch (logic) {
                        case 0: r = a || b; break;
                        case 1: r = a && b; break;
                        case 2: r = a !== b; break;
                        default: r = a === b; break;
                    }
                } else r = e1 ? a : b;
                w[x] = r ? 1 : 0;
            }
        }
    }

    renderLine(y) {
        const fb = this.frameBuffer;
        const brightness = this.inidisp & 0x0f;

        if ((this.inidisp & 0x80) !== 0 || brightness === 0) {
            for (let x = 0; x < 256; x++) {
                const idx = (y * 256 + x) * 4;
                fb[idx] = 0; fb[idx + 1] = 0; fb[idx + 2] = 0; fb[idx + 3] = 255;
            }
            return;
        }

        const mode = this.bgmode;
        const need = this.tm | this.ts;
        for (let i = 0; i < 4; i++) this.bgPri[i].fill(-1);
        this.objPri.fill(-1);

        if (mode === 7) {
            if (need & 3) this.renderMode7(y);
        } else {
            const BPP = [[2,2,2,2],[4,4,2,0],[4,4,0,0],[8,4,0,0],[8,2,0,0],[4,2,0,0],[4,0,0,0]][mode];
            for (let bg = 0; bg < 4; bg++) {
                if (((need >> bg) & 1) && BPP[bg]) this.renderBgLayer(y, bg, BPP[bg]);
            }
        }
        if (need & 0x10) this.renderSprites(y);

        this.calcWindows();
        const order = this.getOrder(mode);
        const backdrop = this.cgram[0] & 0x7fff;
        const fixed = this.fixR | (this.fixG << 5) | (this.fixB << 10);

        this.compose(order, this.tm, this.tmw, this.mainCol, this.mainLay, this.mainObjOk, backdrop);

        const mathMask = this.cgadsub & 0x3f;
        const useSub = (this.cgwsel & 0x02) !== 0;
        if (mathMask && useSub) {
            this.compose(order, this.ts, this.tsw, this.subCol, this.subLay, this.subObjOk, fixed);
        }

        const fbl = (this.cgwsel >> 6) & 3;     // メイン強制黒
        const prv = (this.cgwsel >> 4) & 3;     // カラー演算禁止領域
        const subtract = (this.cgadsub & 0x80) !== 0;
        const halfBit = (this.cgadsub & 0x40) !== 0;
        const cwin = this.win[5];

        for (let x = 0; x < 256; x++) {
            let c = this.mainCol[x];
            const lay = this.mainLay[x];
            const inside = cwin[x] === 1;

            if (fbl === 3 || (fbl === 1 && !inside) || (fbl === 2 && inside)) c = 0;

            if (mathMask) {
                const prevent = prv === 3 || (prv === 1 && !inside) || (prv === 2 && inside);
                let layerOn = ((mathMask >> lay) & 1) !== 0;
                if (lay === 4 && !this.mainObjOk[x]) layerOn = false; // OBJパレット0-3は演算対象外
                if (layerOn && !prevent) {
                    let sc = fixed, half = halfBit;
                    if (useSub) {
                        sc = this.subCol[x];
                        if (this.subLay[x] === 5) half = false; // サブ側がバックドロップなら半減しない
                    }
                    let r = c & 31, g = (c >> 5) & 31, b = (c >> 10) & 31;
                    const sr = sc & 31, sg = (sc >> 5) & 31, sb = (sc >> 10) & 31;
                    if (subtract) { r -= sr; g -= sg; b -= sb; }
                    else { r += sr; g += sg; b += sb; }
                    if (half) { r >>= 1; g >>= 1; b >>= 1; }
                    r = r < 0 ? 0 : r > 31 ? 31 : r;
                    g = g < 0 ? 0 : g > 31 ? 31 : g;
                    b = b < 0 ? 0 : b > 31 ? 31 : b;
                    c = r | (g << 5) | (b << 10);
                }
            }
            this.writePixel((y * 256 + x) * 4, c, brightness);
        }
    }

    // 優先順位テーブルに従い、各ピクセルの最前面を決める
    compose(order, en, wen, outCol, outLay, outObjOk, backdrop) {
        const n = order.length;
        for (let x = 0; x < 256; x++) {
            let col = backdrop, lay = 5, ok = 1;
            for (let k = 0; k < n; k++) {
                const L = order[k][0], P = order[k][1];
                if (!((en >> L) & 1)) continue;
                if (L === 4) {
                    if (this.objPri[x] !== P) continue;
                    if (((wen >> 4) & 1) && this.win[4][x]) continue;
                    col = this.objCol[x]; lay = 4; ok = this.objMath[x];
                    break;
                } else {
                    if (this.bgPri[L][x] !== P) continue;
                    if (((wen >> L) & 1) && this.win[L][x]) continue;
                    col = this.bgCol[L][x]; lay = L;
                    break;
                }
            }
            outCol[x] = col; outLay[x] = lay; outObjOk[x] = ok;
        }
    }

    // BGのタイルマップから1エントリ取得 (tileX/tileYは 0-63 のセル座標)
    tilemapEntry(bg, tileX, tileY) {
        const sc = this.bgsc[bg];
        const screenSize = sc & 0x03;
        let mapAddr = ((sc & 0xfc) << 8) + ((tileY & 0x1f) << 5) + (tileX & 0x1f);
        if ((screenSize & 0x01) !== 0 && (tileX & 0x20) !== 0) mapAddr += 0x400;
        if ((screenSize & 0x02) !== 0 && (tileY & 0x20) !== 0) {
            mapAddr += (screenSize === 3) ? 0x800 : 0x400;
        }
        return this.vram[mapAddr & 0x7fff];
    }

    renderBgLayer(y, bg, bpp) {
        const mode = this.bgmode;
        const charBase = this.bgnba[bg];
        const big = ((this.bgmodeRaw >> (4 + bg)) & 1) !== 0;   // 16x16タイル
        const tshift = big ? 4 : 3;
        const tmask = big ? 15 : 7;

        const hOfs = this.bghofs[bg] & 0x03ff;
        const vOfs = this.bgvofs[bg];
        // 実機は scanline 1 から描き始め、そのラインに VOFS を足す (y は0始まりなので+1)
        const msz = (this.mosaic >> 4) + 1;
        const mos = msz > 1 && ((this.mosaic >> bg) & 1) !== 0;
        const line = mos ? (y + 1) - (y % msz) : y + 1;
        const direct = bpp === 8 && (this.cgwsel & 1) !== 0;

        // Mode 2/4/6 のオフセットチェンジ (BG1/BG2のみ。BG3のマップをスクロール値として使う)
        const opt = (mode === 2 || mode === 4 || mode === 6) && bg < 2;
        const validBit = bg === 0 ? 0x2000 : 0x4000;
        const b3h = this.bghofs[2] & 0x03ff, b3v = this.bgvofs[2];

        const wpt = bpp === 8 ? 32 : (bpp === 4 ? 16 : 8);
        const palBase = mode === 0 ? bg * 32 : 0;
        const cols = this.bgCol[bg], pris = this.bgPri[bg];
        const vram = this.vram, cgram = this.cgram;

        for (let ox = 0; ox < 256; ox++) {
            const x = mos ? ox - (ox % msz) : ox;
            let hs = hOfs, vs = vOfs;

            if (opt) {
                const xx = x + (hOfs & 7);
                if (xx >= 8) {                       // 左端の1タイルは通常のスクロール
                    const cx = ((xx - 8) + (b3h & ~7)) >> 3;
                    const ty = b3v >> 3;
                    const hl = this.tilemapEntry(2, cx, ty);
                    if (mode === 4) {
                        if (hl & validBit) {
                            if (!(hl & 0x8000)) hs = (hOfs & 7) | (hl & 0x3f8);
                            else vs = hl & 0x3ff;
                        }
                    } else {
                        const vl = this.tilemapEntry(2, cx, (b3v + 8) >> 3);
                        if (hl & validBit) hs = (hOfs & 7) | (hl & 0x3f8);
                        if (vl & validBit) vs = vl & 0x3ff;
                    }
                }
            }

            const py = (line + vs) & 0x03ff;
            const px = (x + hs) & 0x03ff;
            const tileY = (py >> tshift) & 0x3f;
            const tileX = (px >> tshift) & 0x3f;
            const ly = py & tmask;
            const lx = px & tmask;

            const entry = this.tilemapEntry(bg, tileX, tileY);
            let tileNum = entry & 0x03ff;
            const palNum = (entry >> 10) & 0x07;
            const prio = (entry >> 13) & 1;
            let fx = (entry & 0x4000) ? (tmask - lx) : lx;
            let fy = (entry & 0x8000) ? (tmask - ly) : ly;

            if (big) {
                tileNum = (tileNum + (fx >> 3) + ((fy >> 3) << 4)) & 0x3ff;
                fx &= 7; fy &= 7;
            }

            const addr = charBase + tileNum * wpt + fy;
            const bit = 7 - fx;
            const p01 = vram[addr & 0x7fff];
            let ci = ((p01 >> bit) & 1) | (((p01 >> (bit + 8)) & 1) << 1);
            if (bpp >= 4) {
                const p23 = vram[(addr + 8) & 0x7fff];
                ci |= (((p23 >> bit) & 1) << 2) | (((p23 >> (bit + 8)) & 1) << 3);
                if (bpp === 8) {
                    const p45 = vram[(addr + 16) & 0x7fff];
                    const p67 = vram[(addr + 24) & 0x7fff];
                    ci |= (((p45 >> bit) & 1) << 4) | (((p45 >> (bit + 8)) & 1) << 5)
                        | (((p67 >> bit) & 1) << 6) | (((p67 >> (bit + 8)) & 1) << 7);
                }
            }
            if (ci === 0) continue;

            if (direct) {
                const r5 = ((ci & 7) << 2) | ((palNum & 1) << 1);
                const g5 = (((ci >> 3) & 7) << 2) | (palNum & 2);
                const b5 = ((ci >> 6) << 3) | (palNum & 4);
                cols[ox] = r5 | (g5 << 5) | (b5 << 10);
            } else {
                const idx = bpp === 8 ? ci : (palBase + palNum * (1 << bpp) + ci);
                cols[ox] = cgram[idx & 0xff] & 0x7fff;
            }
            pris[ox] = prio;
        }
    }

    renderMode7(y) {
        const s16 = (v) => (v << 16) >> 16;
        const s13 = (v) => (v << 19) >> 19;
        const clip = (n) => (n & 0x2000) ? (n | ~1023) : (n & 1023);

        const a = s16(this.m7a), b = s16(this.m7b16), c = s16(this.m7c), d = s16(this.m7d);
        const cx = s13(this.m7x), cy = s13(this.m7y);
        const hofs = s13(this.m7hofs), vofs = s13(this.m7vofs);
        const flipX = (this.m7sel & 1) !== 0;
        const outMode = (this.m7sel >> 6) & 3;
        const extbg = (this.setini & 0x40) !== 0;
        const direct = (this.cgwsel & 1) !== 0;

        const msz = (this.mosaic >> 4) + 1;
        const mos = msz > 1 && (this.mosaic & 1) !== 0;
        const row = mos ? this.scanline - ((this.scanline - 1) % msz) : this.scanline;
        const yy = (this.m7sel & 2) ? 255 - row : row;

        const ox = ((a * clip(hofs - cx)) & ~63) + ((b * clip(vofs - cy)) & ~63) + ((b * yy) & ~63) + (cx << 8);
        const oy = ((c * clip(hofs - cx)) & ~63) + ((d * clip(vofs - cy)) & ~63) + ((d * yy) & ~63) + (cy << 8);

        const cols1 = this.bgCol[0], pris1 = this.bgPri[0];
        const cols2 = this.bgCol[1], pris2 = this.bgPri[1];
        const vram = this.vram, cgram = this.cgram;
        for (let sx = 0; sx < 256; sx++) {
            const x = mos ? sx - (sx % msz) : sx;
            const xx = flipX ? 255 - x : x;
            const px = (ox + a * xx) >> 8;
            const py = (oy + c * xx) >> 8;
            let tile;
            if ((px | py) & ~1023) {
                if (outMode === 2) continue;
                tile = outMode === 3 ? 0 : (vram[((((py >> 3) & 127) << 7) + ((px >> 3) & 127)) & 0x7fff] & 0xff);
            } else {
                tile = vram[((((py >> 3) & 127) << 7) + ((px >> 3) & 127)) & 0x7fff] & 0xff;
            }
            const pix = vram[(tile * 64 + ((py & 7) << 3) + (px & 7)) & 0x7fff] >> 8;
            if (pix === 0) continue;

            if (direct) {
                cols1[sx] = ((pix & 7) << 2) | ((((pix >> 3) & 7) << 2) << 5) | (((pix >> 6) << 3) << 10);
            } else {
                cols1[sx] = cgram[pix] & 0x7fff;
            }
            pris1[sx] = 0;

            if (extbg && (pix & 0x7f) !== 0) {
                cols2[sx] = cgram[pix & 0x7f] & 0x7fff;
                pris2[sx] = pix >> 7;
            }
        }
    }

    renderSprites(y) {
        const DIMS = [
            [8, 8, 16, 16], [8, 8, 32, 32], [8, 8, 64, 64], [16, 16, 32, 32],
            [16, 16, 64, 64], [32, 32, 64, 64], [16, 32, 32, 64], [16, 32, 32, 32]
        ];
        const dims = DIMS[(this.obsel >> 5) & 0x07];
        const nameBase = (this.obsel & 0x07) << 13;
        const gap = 0x1000 + (((this.obsel >> 3) & 0x03) << 12);
        const oam = this.oam, vram = this.vram, cgram = this.cgram;

        // このラインに掛かるスプライトを若い番号から最大32個
        const list = [];
        const first = this.oamRot ? ((this.oamReload >> 1) & 0x7f) : 0;
        for (let n = 0; n < 128; n++) {
            const i = (first + n) & 0x7f;
            const hb = oam[0x200 + (i >> 2)];
            const ext = (hb >> ((i & 3) << 1)) & 0x03;
            const large = (ext & 2) !== 0;
            const w = large ? dims[2] : dims[0];
            const h = large ? dims[3] : dims[1];
            const sy = oam[(i << 2) + 1];
            if (((y - sy) & 0xff) >= h) continue;
            let sx = oam[i << 2] | ((ext & 1) << 8);
            if (sx >= 256) sx -= 512;
            if (sx + w <= 0) continue;
            if (list.length >= 32) { this.rangeOver = true; break; }
            list.push(i);
        }

        // 番号の大きい方から描き、若い番号が上書きする
        for (let k = list.length - 1; k >= 0; k--) {
            const i = list[k];
            const base = i << 2;
            const hb = oam[0x200 + (i >> 2)];
            const ext = (hb >> ((i & 3) << 1)) & 0x03;
            const large = (ext & 2) !== 0;
            const w = large ? dims[2] : dims[0];
            const h = large ? dims[3] : dims[1];
            let sx = oam[base] | ((ext & 1) << 8);
            if (sx >= 256) sx -= 512;
            const sy = oam[base + 1];
            const tileBase = oam[base + 2];
            const attr = oam[base + 3];
            const flipX = (attr & 0x40) !== 0, flipY = (attr & 0x80) !== 0;
            const palNum = (attr >> 1) & 0x07;
            const prio = (attr >> 4) & 0x03;
            const table = nameBase + ((attr & 1) ? gap : 0);

            const dy = (y - sy) & 0xff;
            const ty = flipY ? (h - 1 - dy) : dy;
            const subY = ty >> 3, fineY = ty & 7;

            for (let dx = 0; dx < w; dx++) {
                const px = sx + dx;
                if (px < 0 || px >= 256) continue;
                const tx = flipX ? (w - 1 - dx) : dx;
                const subX = tx >> 3, fineX = tx & 7;

                // 16タイル幅の中で桁あふれ(ラップ)する実機のタイル番号計算
                const tile = ((((tileBase >> 4) + subY) & 0x0f) << 4) | (((tileBase & 0x0f) + subX) & 0x0f);
                const addr = table + tile * 16 + fineY;
                const bit = 7 - fineX;
                const p01 = vram[addr & 0x7fff];
                const p23 = vram[(addr + 8) & 0x7fff];
                const ci = ((p01 >> bit) & 1) | (((p01 >> (bit + 8)) & 1) << 1)
                         | (((p23 >> bit) & 1) << 2) | (((p23 >> (bit + 8)) & 1) << 3);
                if (ci === 0) continue;

                this.objCol[px] = cgram[128 + palNum * 16 + ci] & 0x7fff;
                this.objPri[px] = prio;
                this.objMath[px] = palNum >= 4 ? 1 : 0;
            }
        }
    }
}