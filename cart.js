class cart {
    constructor(buf) {
        let data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
        if (data.length % 1024 === 512) data = data.subarray(512); // SMCヘッダ除去
        this.rom = data;
        this.isHiROM = this.detectHiROM();

        // ヘッダのSRAMサイズ (1KB << n)。0なら小さな枠だけ確保。2の累乗に丸めてマスク演算に使う
        const hdr = this.isHiROM ? 0xFFC0 : 0x7FC0;
        const code = this.rom.length > hdr + 0x18 ? this.rom[hdr + 0x18] : 0;
        let size = (code > 0 && code <= 7) ? (0x400 << code) : 0x2000;
        this.sram = new Uint8Array(size);
        this.sramMask = size - 1;
    }

    reset() {
        // バッテリーバックアップ相当のためSRAMはクリアしない
    }

    detectHiROM() {
        return this.scoreHeader(0xFFC0) > this.scoreHeader(0x7FC0);
    }

    scoreHeader(offset) {
        if (this.rom.length < offset + 0x40) return -1;
        let score = 0;

        const complement = this.rom[offset + 0x1C] | (this.rom[offset + 0x1D] << 8);
        const checksum   = this.rom[offset + 0x1E] | (this.rom[offset + 0x1F] << 8);
        if (((complement + checksum) & 0xFFFF) === 0xFFFF) score += 4;

        const mapMode = this.rom[offset + 0x15];
        const isHiMode = (mapMode & 0x01) !== 0;
        if (offset === 0xFFC0 && isHiMode) score += 2;
        if (offset === 0x7FC0 && !isHiMode) score += 2;

        const resetVector = this.rom[offset + 0x3C] | (this.rom[offset + 0x3D] << 8);
        if (resetVector >= 0x8000) score += 2;

        let asciiCount = 0;
        for (let i = 0; i < 21; i++) {
            const ch = this.rom[offset + i];
            if (ch >= 0x20 && ch <= 0x7E) asciiCount++;
        }
        if (asciiCount >= 15) score += 2;

        return score;
    }

    // undefined を返すとバス側でオープンバス(mdr)になる
    read(bank, addr, mdr) {
        const b = bank & 0x7f;
        if (this.isHiROM) {
            if (b <= 0x3f) {
                if (b >= 0x20 && addr >= 0x6000 && addr <= 0x7fff) {
                    return this.sram[(((bank & 0x1f) << 13) | (addr & 0x1fff)) & this.sramMask];
                }
                if (addr < 0x8000) return undefined; // $0000-$7FFFはROMではない
            }
            return this.rom[(((bank & 0x3f) << 16) | addr) % this.rom.length];
        } else {
            if (b >= 0x70 && addr < 0x8000) {
                return this.sram[(((bank & 0x0f) << 15) | addr) & this.sramMask];
            }
            if (addr >= 0x8000 || b >= 0x40) {
                return this.rom[(((bank & 0x7f) << 15) | (addr & 0x7fff)) % this.rom.length];
            }
            return undefined;
        }
    }

    write(bank, addr, value) {
        const b = bank & 0x7f;
        if (this.isHiROM) {
            if (b >= 0x20 && b <= 0x3f && addr >= 0x6000 && addr <= 0x7fff) {
                this.sram[(((bank & 0x1f) << 13) | (addr & 0x1fff)) & this.sramMask] = value & 0xff;
            }
        } else {
            if (b >= 0x70 && addr < 0x8000) {
                this.sram[(((bank & 0x0f) << 15) | addr) & this.sramMask] = value & 0xff;
            }
        }
    }
}