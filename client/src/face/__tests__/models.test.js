import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MODEL_FILES, modelUrl } from '../modelHashes.js';
import { faceRegion } from '../engine.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('versioned model URLs', () => {
  it('append the first 12 hex chars of the pinned sha256', () => {
    expect(modelUrl('face_detection_yunet_2023mar.onnx')).toBe('face_detection_yunet_2023mar.onnx?v=8f2383e4dd3c');
    expect(modelUrl('face_recognition_sface_2021dec.onnx')).toBe('face_recognition_sface_2021dec.onnx?v=0ba9fbfa01b5');
    MODEL_FILES.forEach((m) => expect(m.sha).toMatch(/^[0-9a-f]{64}$/));
  });
  it('an unknown file is an error, not an unversioned URL', () => {
    expect(() => modelUrl('other.onnx')).toThrow(/Unknown model/);
  });
  it('fetch-models.mjs uses the same hashes (it imports them, it does not keep its own copy)', () => {
    const src = readFileSync(join(root, 'scripts', 'fetch-models.mjs'), 'utf8');
    expect(src).toContain("from '../src/face/modelHashes.js'");
    MODEL_FILES.forEach((m) => expect(src).not.toContain(m.sha));
  });
});

describe('faceRegion', () => {
  it('grows the box and stays inside the frame', () => {
    const r = faceRegion({ x: 500, y: 200, w: 100, h: 120 }, 1280, 720);
    expect(r).toEqual({ x: 410, y: 110, w: 280, h: 300 });
  });
  it('is clamped at the edges', () => {
    const r = faceRegion({ x: 10, y: 5, w: 100, h: 100 }, 200, 150);
    expect(r.x).toBe(0); expect(r.y).toBe(0);
    expect(r.x + r.w).toBe(185); expect(r.y + r.h).toBe(150);
  });
});
