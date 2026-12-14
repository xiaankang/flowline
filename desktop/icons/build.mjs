// Run after npm ci and npx playwright install chromium --only-shell.
// Both icon formats are generated on any host, without an OS-specific packaging tool.
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const file = name => new URL(name, import.meta.url);
const mark = '../../dist/favicon.svg';
const svg = await readFile(file(mark), 'utf8');
const mac = (await readFile(file('mac.svg'), 'utf8'))
  .replace(mark, 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));

async function render(page, source, sizes, smallArgb = false) {
  const images = new Map();
  for (const size of new Set(sizes)) {
    const data = await page.evaluate(async ({ source, size, smallArgb }) => {
      const image = new Image(size, size);
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, size, size);
      if (ctx.getImageData(size / 2, size / 2, 1, 1).data[3] !== 255) throw new Error('Empty app icon');
      if (smallArgb && size <= 32) {
        // The two small non-Retina ICNS slots use planar ARGB. Each control
        // byte 127 introduces 128 literal channel samples (no run encoding).
        const pixels = ctx.getImageData(0, 0, size, size).data;
        const bytes = ['ARGB'];
        for (const channel of [3, 0, 1, 2]) {
          for (let i = 0; i < size * size; i++) {
            if (i % 128 === 0) bytes.push(String.fromCharCode(127));
            bytes.push(String.fromCharCode(pixels[4 * i + channel]));
          }
        }
        return btoa(bytes.join(''));
      }
      return canvas.toDataURL().split(',')[1];
    }, { source, size, smallArgb });
    images.set(size, Buffer.from(data, 'base64'));
  }
  return images;
}

async function windowsIcon(page) {
  const images = await render(page, svg, [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]);
  const directory = Buffer.alloc(6 + images.size * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.size, 4);
  let entry = 6, offset = directory.length;
  for (const [size, png] of images) {
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
    entry += 16;
  }
  return Buffer.concat([directory, ...images.values()]);
}

function chunk(type, data) {
  const header = Buffer.alloc(8);
  header.write(type, 0, 'ascii');
  header.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([header, data]);
}

async function macIcon(page) {
  const small = await render(page, mac, [16, 32], true);
  const sizes = {
    ic07: 128, ic08: 256, ic09: 512,
    ic11: 32, ic12: 64, ic13: 256, ic14: 512, ic10: 1024, // Retina
  };
  const images = await render(page, mac, Object.values(sizes));
  const entries = [chunk('ic04', small.get(16)), chunk('ic05', small.get(32))];
  for (const [type, size] of Object.entries(sizes)) entries.push(chunk(type, images.get(size)));
  return chunk('icns', Buffer.concat(entries));
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await writeFile(file('app.ico'), await windowsIcon(page));
  await writeFile(file('app.icns'), await macIcon(page));
} finally {
  await browser.close();
}
