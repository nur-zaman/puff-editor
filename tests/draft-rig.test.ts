import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { draftRig, pngSize } from '../src/rig/draft';

const template = JSON.parse(readFileSync('samples/miko-qipao/rig.json', 'utf8'));

describe('draft rig', () => {
  it('matches tools/new-project.py for the same image size', () => {
    // new-project.py writes into projects/; run its create() in a throwaway copy of the logic's
    // inputs by importing it with ROOT pointing at the repo, and only read back the JSON it returns
    const py = `
import json, sys
sys.path.insert(0, 'tools')
import importlib.util
spec = importlib.util.spec_from_file_location('np', 'tools/new-project.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
captured = {}
m.save_json = lambda rig, path: captured.setdefault('rig', rig)
m.shutil.copyfile = lambda *a, **k: None
class P:
    def __init__(self, *a): pass
import pathlib
orig_mkdir = pathlib.Path.mkdir
pathlib.Path.mkdir = lambda *a, **k: None
from PIL import Image
img = Image.new('RGBA', (1000, 1400)); tmp = sys.argv[1]; img.save(tmp)
m.create(pathlib.Path(tmp), 'draft-rig-test-never-written')
print(json.dumps(captured['rig']))
`;
    const dir = mkdtempSync(join(tmpdir(), 'puff-draft-'));
    try {
      const r = spawnSync('uv', ['run', '--with', 'pillow', 'python', '-c', py, join(dir, 'x.png')], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
      expect(draftRig(1000, 1400, template)).toEqual(JSON.parse(r.stdout.trim().split('\n').pop()!));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  it('reads PNG sizes and rejects other bytes', () => {
    expect(pngSize(readFileSync('samples/miko-qipao/source.png'))).toEqual({ width: template.image.width, height: template.image.height });
    expect(pngSize(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(pngSize(Buffer.from('GIF89a................................'))).toBeNull();
  });
});
