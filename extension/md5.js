// The Bilibili WBI protocol specifies MD5 over the query string and public key.
const shifts = [
  [7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]
];
const constants = Array.from({ length: 64 }, (_, index) =>
  Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000)
);
const rounds = [
  [(b, c, d) => (b & c) | (~b & d), i => i],
  [(b, c, d) => (d & b) | (~d & c), i => (5 * i + 1) % 16],
  [(b, c, d) => b ^ c ^ d, i => (3 * i + 5) % 16],
  [(b, c, d) => c ^ (b | ~d), i => (7 * i) % 16]
];

export function md5(value) {
  const input = new TextEncoder().encode(value);
  const bytes = new Uint8Array(Math.ceil((input.length + 9) / 64) * 64);
  const data = new DataView(bytes.buffer);
  bytes.set(input);
  bytes[input.length] = 0x80;
  data.setBigUint64(bytes.length - 8, BigInt(input.length) * 8n, true);

  let hash = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let block = 0; block < bytes.length; block += 64) {
    let [a, b, c, d] = hash;
    for (let i = 0; i < 64; i += 1) {
      const round = i >>> 4;
      const [mix, word] = rounds[round];
      const x = (a + mix(b, c, d) + constants[i] + data.getInt32(block + 4 * word(i), true)) | 0;
      const shift = shifts[round][i % 4];
      const rotated = (x << shift) | (x >>> (32 - shift));
      [a, b, c, d] = [d, (b + rotated) | 0, b, c];
    }
    const result = [a, b, c, d];
    hash = hash.map((word, index) => (word + result[index]) >>> 0);
  }
  const output = new DataView(new ArrayBuffer(16));
  hash.forEach((word, index) => output.setUint32(index * 4, word, true));
  return Array.from(new Uint8Array(output.buffer), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}
