import test from 'node:test';
import assert from 'node:assert/strict';
import {Framer} from '../capture.js';

for (const rate of [16000,44100,48000]) {
  test(`one second at ${rate} Hz yields sixteen full 960-sample frames`, () => {
    let frames = 0;
    const framer = new Framer(rate,16000,960,frame => {
      assert.equal(frame.length,960);
      assert.ok(frame.every(x=>Math.abs(x-0.25)<1e-6));
      frames++;
    });
    const input = new Float32Array(rate).fill(.25);
    for(let offset=0;offset<rate;offset+=128)framer.feed(input.subarray(offset,offset+128));
    assert.equal(frames,16);
    assert.equal(framer.index,640);
  });
}
