"""fsl.py: read FORScan live streaming logs (.fsl, version 3).
Layout: header from 0x30 (u16 version, u32 time, u32 0, u32 profile offset, u32 profile end, u32 record count,
u16 0, u32 channels), records from 0x4A: [channels x i32 value][u32 time ms]; 0xCDCDDCDC = no value yet.
At the end 'FORScan PID profile' with one [u32 PID hash][u8 1][u8 unit][..] per channel. Values are raw integers."""
import struct
MISSING = 0xCDCDDCDC - (1 << 32)
def read(path):
    d = open(path, 'rb').read()
    ver, t0, _, poff, pend, n = struct.unpack('<HIIIII', d[0x30:0x4A - 4])
    ch = struct.unpack('<I', d[0x46:0x4A])[0]
    rec = 4 * ch + 4; rows = []
    for k in range(n):
        o = 0x4A + k * rec
        vals = list(struct.unpack('<%di' % ch, d[o:o + 4 * ch])); ts = struct.unpack('<I', d[o + 4 * ch:o + rec])[0]
        rows.append((ts, [None if v == MISSING else v for v in vals]))
    p = d[poff:]; base = p.find(b'\x08\x00', 48) if False else 54  # Profil: 48 Byte Text, 6 Byte Kopf
    ids = []
    o = 48 + 6
    for c in range(ch):
        h, one, unit = struct.unpack('<IBB', p[o:o + 6]); ids.append((hex(h), unit)); o += 12
    return rows, ids
