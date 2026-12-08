import { randomBytes, scrypt } from 'node:crypto';
import { createInterface } from 'node:readline';

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const MAX_MEMORY = 64 * 1024 * 1024;

function readPassword() {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const output = process.stdout;
    const terminal = Boolean(input.isTTY && typeof input.setRawMode === 'function');
    if (!terminal) {
      const rl = createInterface({ input, crlfDelay: Infinity, terminal: false });
      rl.once('line', (line) => {
        rl.close();
        resolve(line);
      });
      rl.once('error', reject);
      return;
    }

    output.write('Admin password (input hidden): ');
    input.setRawMode(true);
    input.resume();
    let value = '';
    const onData = (buffer) => {
      const char = buffer.toString('utf8');
      if (char === '\u0003') {
        input.setRawMode(false);
        input.pause();
        output.write('\n');
        reject(new Error('Cancelled.'));
      } else if (char === '\r' || char === '\n') {
        input.off('data', onData);
        input.setRawMode(false);
        input.pause();
        output.write('\n');
        resolve(value);
      } else if (char === '\u007f' || char === '\b') {
        value = value.slice(0, -1);
      } else if (char >= ' ' && char.length === 1 && value.length < 256) {
        value += char;
      }
    };
    input.on('data', onData);
  });
}

const password = await readPassword();
if (password.length < 12 || password.length > 256) {
  console.error('Password must be 12 to 256 characters. No hash was created.');
  process.exitCode = 1;
} else {
  const salt = randomBytes(16);
  scrypt(password, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: MAX_MEMORY,
  }, (error, derivedKey) => {
    if (error) {
      console.error('Could not create password hash.');
      process.exitCode = 1;
      return;
    }
    console.log(`scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derivedKey.toString('hex')}`);
  });
}
