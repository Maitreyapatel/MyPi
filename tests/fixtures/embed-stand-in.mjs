// A stand-in for MyPi's local search model (packages/memory/src/embed-worker.ts), with the same messages. It loads the real
// onnxruntime binding when MYPI_TEST_ONNX names it: that loads once in a process, which is what broke search in a worker thread.
import { createRequire } from 'node:module';

const send = (message, done) => process.send?.(message, done);
process.on('disconnect', () => process.exit(0));
if (process.env.MYPI_TEST_ONNX) createRequire(import.meta.url)(process.env.MYPI_TEST_ONNX);
if (process.env.MYPI_TEST_EMBED_FAIL)
  send({ failed: 'the stand-in could not start' }, () => process.exit(1));
else
  process.on('message', (message) => {
    // A crash in the middle of the work.
    if (message.text === 'crash') process.exit(3);
    const vector = Array.from({ length: 384 }, (_, i) => (i === message.text.length % 384 ? 1 : 0));
    send({ id: message.id, vector });
  });
