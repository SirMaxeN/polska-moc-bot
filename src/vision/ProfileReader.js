import { Worker } from 'node:worker_threads';

/**
 * Reads the player name and equipment from a profile screenshot in a worker thread. A broken image or an engine crash cannot
 * stop the bot, and the engine's memory is returned to the host once the reader is idle.
 */
export class ProfileReader {
  constructor({ idle = 15000, timeout = 30000 } = {}) {
    this.idle = idle;
    this.timeout = timeout;
    this.queue = Promise.resolve();
    this.sequence = 0;
  }

  read(png) {
    const result = this.queue.then(() => this.readNow(png));
    this.queue = result.catch(() => {});
    return result;
  }

  async readNow(png) {
    clearTimeout(this.idleTimer);
    const worker = this.worker ??= new Worker(new URL('./ProfileWorker.js', import.meta.url));
    const id = ++this.sequence;
    let timer;
    let settle;
    try {
      return await new Promise((resolve, reject) => {
        settle = { message: reply => reply.id === id && (reply.error ? reject(new Error(reply.error)) : resolve(reply.result)),
          error: reject, exit: () => reject(new Error('OCR worker stopped')) };
        for (const [event, listener] of Object.entries(settle)) worker.on(event, listener);
        timer = setTimeout(() => reject(new Error('OCR timed out')), this.timeout);
        worker.postMessage({ id, image: png });
      });
    } catch (error) {
      await this.close();
      throw error;
    } finally {
      clearTimeout(timer);
      for (const [event, listener] of Object.entries(settle)) worker.off(event, listener);
      if (this.worker) {
        this.idleTimer = setTimeout(() => void this.close(), this.idle);
        this.idleTimer.unref();
        worker.unref();
      }
    }
  }

  async close() {
    clearTimeout(this.idleTimer);
    const worker = this.worker;
    this.worker = null;
    // A late failure of a discarded worker must not become an uncaught error.
    worker?.on('error', () => {});
    await worker?.terminate();
  }
}
