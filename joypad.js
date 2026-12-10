class joypad {
    constructor() {
        this.state = [0x0000, 0x0000];      // 1P, 2P 現在のボタン状態
        this.shiftReg = [0x0000, 0x0000];   // 手動シリアル読み取り用シフトレジスタ
        this.autoData = [0x0000, 0x0000];   // 自動読み取り結果 ($4218-$421B)
        this.strobe = false;
    }

    reset() {
        this.state.fill(0);
        this.shiftReg.fill(0);
        this.autoData.fill(0);
        this.strobe = false;
    }

    setButton(player, buttonMask, pressed) {
        if (pressed) {
            this.state[player] |= buttonMask;
        } else {
            this.state[player] &= ~buttonMask;
        }
        // 十字キーの左右・上下同時押しは実機では起こらないので反対方向を解除
        if (pressed) {
            const opp = { 0x0800: 0x0400, 0x0400: 0x0800, 0x0200: 0x0100, 0x0100: 0x0200 }[buttonMask];
            if (opp) this.state[player] &= ~opp;
        }
    }

    writeStrobe(value) {
        // strobe=1の間は常に最新状態をラッチし続ける (立ち下がりで確定)
        this.strobe = (value & 0x01) !== 0;
        this.shiftReg[0] = this.state[0];
        this.shiftReg[1] = this.state[1];
    }

    readSerial(port) {
        if (this.strobe) {
            return (this.state[port] >> 15) & 0x01;
        }
        const bit = (this.shiftReg[port] >> 15) & 0x01;
        this.shiftReg[port] = ((this.shiftReg[port] << 1) | 0x01) & 0xffff;
        return bit;
    }

    autoRead() {
        this.autoData[0] = this.state[0];
        this.autoData[1] = this.state[1];
    }

    readAuto(index) {
        // index: 0=$4218(1P L), 1=$4219(1P H), 2=$421A(2P L), 3=$421B(2P H)
        const player = (index >> 1) & 0x01;
        const isHigh = (index & 0x01) !== 0;
        return isHigh ? (this.autoData[player] >> 8) & 0xff : this.autoData[player] & 0xff;
    }
}