import { mkdir, open, rename, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export class PetDiagnosticClip {
  static MAX_BYTES = 160 * 1024 * 1024;

  constructor(directory, testerId) {
    this.directory = directory ? join(directory, 'pet-clips') : null;
    this.testerId = testerId ?? PetDiagnosticClip.testerFromFile(directory);
    this.busy = false;
  }

  static testerFromFile(directory) {
    if (!directory) return null;
    try {
      return readFileSync(join(dirname(directory), 'ios-pet-clip-tester.id'), 'utf8').trim();
    } catch { return null; }
  }

  get enabled() {
    return Boolean(this.directory && /^\d{15,22}$/.test(this.testerId ?? ''));
  }

  allows(device) {
    return this.enabled && device.user_id === this.testerId;
  }

  async save(request, metadata, size) {
    const pending = join(this.directory, 'latest.bspets.pending');
    this.busy = true;
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const file = await open(pending, 'w', 0o600);
      try {
        await file.writeFile(JSON.stringify(metadata) + '\n');
        let received = 0;
        for await (const chunk of request) {
          received += chunk.length;
          if (received > size) throw new Error('Clip exceeded its declared length.');
          await file.writeFile(chunk);
        }
        if (received !== size) throw new Error('Clip upload was incomplete.');
      } finally {
        await file.close();
      }
      await rename(pending, join(this.directory, 'latest.bspets'));
    } finally {
      try { await rm(pending, { force: true }); }
      finally { this.busy = false; }
    }
  }
}
