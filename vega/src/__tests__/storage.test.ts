/**
 * Ported from the behaviour of signage/storage/LocalStorageManager.java,
 * MediaValidator.java and MediaDownloadManager.java.
 *
 * The Android originals have no unit tests of their own -- they are written against
 * java.io.File and android.media, so they could only run on a device. Pushing the filesystem
 * behind FsPort is what makes these testable at all, so the cases below are written from the
 * Java source's stated contract, with the Vega-specific divergences pinned down explicitly.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeMediaFile, localFileName, type MediaFile } from '../signage/model/mediaFile.ts';
import { joinPath } from '../signage/storage/fsPort.ts';
import {
  LocalStorageManager, SAFETY_MARGIN, companyFolderName,
} from '../signage/storage/localStorageManager.ts';
import { MediaDownloadManager } from '../signage/storage/mediaDownloadManager.ts';
import { base64ToBytes, isComplete, sniff } from '../signage/storage/mediaValidator.ts';
import { HTML_HEADER, JPEG_HEADER, MP4_HEADER, MemoryFs, body } from './memoryFs.ts';

const DIR = '/data/Birrung';

function video(id: string, size: number, url = `https://x/${id}.mp4`): MediaFile {
  return makeMediaFile(id, 'video', url, size, '', 0, 0);
}
function image(id: string, size: number, url = `https://x/${id}.jpg`): MediaFile {
  return makeMediaFile(id, 'image', url, size, '', 0, 0);
}

async function manager(fs: MemoryFs, company = 'Birrung'): Promise<LocalStorageManager> {
  const m = new LocalStorageManager(fs, company);
  await m.init();
  return m;
}

describe('companyFolderName', () => {
  test('blank falls back to Signage', () => {
    assert.equal(companyFolderName(''), 'Signage');
    assert.equal(companyFolderName('   '), 'Signage');
    assert.equal(companyFolderName(null), 'Signage');
    assert.equal(companyFolderName(undefined), 'Signage');
  });

  test('unsafe characters become underscores, exactly as Android', () => {
    assert.equal(companyFolderName('Birrung TV'), 'Birrung_TV');
    assert.equal(companyFolderName('  Café/Bar  '), 'Caf__Bar');
    assert.equal(companyFolderName('a.b-c_1'), 'a.b-c_1');
  });
});

describe('LocalStorageManager.isDownloaded', () => {
  test('absent, empty and mismatched files are all rejected', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v1', 100);

    assert.equal(await m.isDownloaded(f), false, 'absent');

    fs.seed(m.localPath(f), []);
    assert.equal(await m.isDownloaded(f), false, 'zero length');

    fs.seed(m.localPath(f), body(MP4_HEADER, 99));
    assert.equal(await m.isDownloaded(f), false, 'size mismatch');

    fs.seed(m.localPath(f), body(MP4_HEADER, 100));
    assert.equal(await m.isDownloaded(f), true, 'size match');
  });

  test('a file the backend never sized is accepted on existence alone', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v1', 0);
    fs.seed(m.localPath(f), body(MP4_HEADER, 10));
    assert.equal(await m.isDownloaded(f), true);
  });

  test('VEGA DIVERGENCE: a size Vega withholds is not treated as a mismatch', async () => {
    // getInfoAsync returned no size on the virtual device. Rejecting the file there would
    // re-download working content every sync, and offline would delete the only copy.
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v1', 100);
    fs.seed(m.localPath(f), body(MP4_HEADER, 100));
    fs.reportSizes = false;
    assert.equal(await m.isDownloaded(f), true);
  });
});

describe('LocalStorageManager budget', () => {
  test('the quota arm caps the budget', async () => {
    const fs = new MemoryFs();
    fs.freeDisk = 100 * 1024 * 1024 * 1024; // disk is not the constraint
    const m = await manager(fs);
    m.setMaxAppStorageBytes(1000);
    fs.seed(joinPath(DIR, 'a.mp4'), body(MP4_HEADER, 400));

    assert.equal(await m.currentUsageBytes(), 400);
    assert.equal(await m.availableBudgetBytes(), 600);
    assert.equal(await m.canFit(600), true);
    assert.equal(await m.canFit(601), false);
  });

  test('the disk arm caps the budget, less the safety margin', async () => {
    const fs = new MemoryFs();
    fs.freeDisk = SAFETY_MARGIN + 500;
    const m = await manager(fs);
    assert.equal(await m.availableBudgetBytes(), 500);
  });

  test('budget is never negative', async () => {
    const fs = new MemoryFs();
    fs.freeDisk = 10;
    const m = await manager(fs);
    assert.equal(await m.availableBudgetBytes(), 0);
    assert.equal(await m.canFit(1), false);
  });

  test('an unknown size needs comfortable headroom, not merely a non-zero budget', async () => {
    const fs = new MemoryFs();
    fs.freeDisk = SAFETY_MARGIN * 2 + 1;
    const m = await manager(fs);
    assert.equal(await m.canFit(0), true);

    fs.freeDisk = SAFETY_MARGIN + 10;
    assert.equal(await m.canFit(0), false, 'budget below the margin');
  });

  test('bookkeeping files are not counted against the budget', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v1', 50);
    await m.touch(f); // no file yet, so nothing is written
    fs.seed(m.localPath(f), body(MP4_HEADER, 50));
    await m.touch(f); // now writes .lru.json
    assert.ok(fs.names(DIR).includes('.lru.json'), 'index exists');
    assert.equal(await m.currentUsageBytes(), 50, 'only the media counts');
  });
});

describe('LocalStorageManager eviction', () => {
  test('least-recently-USED goes first, and touch reorders it', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const a = video('a', 100);
    const b = video('b', 100);
    const c = video('c', 100);
    for (const f of [a, b, c]) fs.seed(m.localPath(f), body(MP4_HEADER, 100));

    // Seeded oldest-first, so without any touch, 'a' is the eviction candidate.
    await m.touch(a); // a is now the most recently used; b is the oldest

    const freed = await m.evictLruExcept(new Set(), 100);
    assert.equal(freed, 100);
    assert.equal(fs.exists(m.localPath(b)), false, 'b evicted');
    assert.equal(fs.exists(m.localPath(a)), true, 'a kept -- touched');
    assert.equal(fs.exists(m.localPath(c)), true, 'c kept -- enough was freed');
  });

  test('protected files are never evicted, even as the oldest', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const a = video('a', 100);
    const b = video('b', 100);
    fs.seed(m.localPath(a), body(MP4_HEADER, 100));
    fs.seed(m.localPath(b), body(MP4_HEADER, 100));

    const freed = await m.evictLruExcept(new Set([localFileName(a)]), 1000);
    assert.equal(freed, 100, 'only b could go');
    assert.equal(fs.exists(m.localPath(a)), true);
    assert.equal(fs.exists(m.localPath(b)), false);
  });

  test('eviction stops as soon as enough has been freed', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    for (const id of ['a', 'b', 'c']) {
      fs.seed(m.localPath(video(id, 100)), body(MP4_HEADER, 100));
    }
    const freed = await m.evictLruExcept(new Set(), 150);
    assert.equal(freed, 200, 'two files, then stop');
    assert.equal(fs.names(DIR).filter(n => n.endsWith('.mp4')).length, 1);
  });
});

describe('LocalStorageManager.cleanupUnreferenced', () => {
  test('removes unreferenced content, keeps referenced, never touches the index', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const keep = video('keep', 10);
    const drop = video('drop', 10);
    fs.seed(m.localPath(keep), body(MP4_HEADER, 10));
    fs.seed(m.localPath(drop), body(MP4_HEADER, 10));
    await m.touch(keep); // creates .lru.json

    const removed = await m.cleanupUnreferenced(new Set([localFileName(keep)]));
    assert.equal(removed, 1);
    assert.equal(fs.exists(m.localPath(keep)), true);
    assert.equal(fs.exists(m.localPath(drop)), false);
    assert.ok(fs.names(DIR).includes('.lru.json'), 'index survives cleanup');
  });

  test('an orphaned .part goes, but a referenced one is left to be finished', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const wanted = video('wanted', 10);
    const gone = video('gone', 10);
    fs.seed(m.partPath(wanted), body(MP4_HEADER, 4));
    fs.seed(m.partPath(gone), body(MP4_HEADER, 4));

    const removed = await m.cleanupUnreferenced(new Set([localFileName(wanted)]));
    assert.equal(removed, 1);
    assert.equal(fs.exists(m.partPath(wanted)), true);
    assert.equal(fs.exists(m.partPath(gone)), false);
  });
});

describe('LocalStorageManager.mostRecentPlayableFile', () => {
  test('picks the newest real file and ignores parts, empties and bookkeeping', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const old = video('old', 10);
    const recent = video('recent', 10);
    fs.seed(m.localPath(old), body(MP4_HEADER, 10));
    fs.seed(joinPath(DIR, 'empty.mp4'), []);
    fs.seed(m.partPath(video('half', 10)), body(MP4_HEADER, 5));
    fs.seed(m.localPath(recent), body(MP4_HEADER, 10));
    await m.touch(recent);

    assert.equal(await m.mostRecentPlayableFile(), m.localPath(recent));
  });

  test('null when there is nothing usable', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    fs.seed(m.partPath(video('half', 10)), body(MP4_HEADER, 5));
    assert.equal(await m.mostRecentPlayableFile(), null);
  });
});

describe('MediaValidator.sniff', () => {
  const cases: [string, number[], string][] = [
    ['JPEG', JPEG_HEADER, 'image'],
    ['PNG', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image'],
    ['GIF', [...'GIF89a'].map(c => c.charCodeAt(0)), 'image'],
    ['BMP', [...'BM'].map(c => c.charCodeAt(0)), 'image'],
    ['MP4', MP4_HEADER, 'video'],
    ['WebM', [0x1a, 0x45, 0xdf, 0xa3], 'video'],
    ['HTML error page', HTML_HEADER, 'text'],
    ['JSON error body', [...'{"error":1}'].map(c => c.charCodeAt(0)), 'text'],
    ['empty', [], 'empty'],
    ['garbage', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'unknown'],
  ];
  for (const [name, bytes, expected] of cases) {
    test(`${name} -> ${expected}`, () => assert.equal(sniff(bytes), expected));
  }

  test('WEBP needs the marker at offset 8, not just RIFF', () => {
    const riff = [...'RIFF'].map(c => c.charCodeAt(0));
    const webp = [...'WEBP'].map(c => c.charCodeAt(0));
    assert.equal(sniff([...riff, 0, 0, 0, 0, ...webp]), 'image');
    assert.equal(sniff([...riff, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]), 'unknown', 'WAVE is not');
  });
});

describe('base64ToBytes', () => {
  test('round-trips the headers the sniffer relies on', () => {
    const b64 = Buffer.from(Uint8Array.from(MP4_HEADER)).toString('base64');
    assert.deepEqual(base64ToBytes(b64), MP4_HEADER);
  });

  test('tolerates whitespace and padding', () => {
    assert.deepEqual(base64ToBytes('/9j/ 4A==\n'), [0xff, 0xd8, 0xff, 0xe0]);
  });
});

describe('MediaValidator.isComplete', () => {
  test('fast path: a stated size decides it, both ways', async () => {
    const fs = new MemoryFs();
    const f = video('v', 100);
    fs.seed('/data/v.mp4', body(MP4_HEADER, 100));
    assert.equal(await isComplete(fs, f, '/data/v.mp4'), true);

    fs.seed('/data/v.mp4', body(MP4_HEADER, 99));
    assert.equal(await isComplete(fs, f, '/data/v.mp4'), false);
  });

  test('fast path beats content: a sized HTML page still fails on length', async () => {
    const fs = new MemoryFs();
    const f = video('v', 100);
    fs.seed('/data/v.mp4', body(HTML_HEADER, 50));
    assert.equal(await isComplete(fs, f, '/data/v.mp4'), false);
  });

  test('fallback catches the real backend failure: an error page saved as .mp4', async () => {
    const fs = new MemoryFs();
    const f = video('v', 0); // backend stated no size
    fs.seed('/data/v.mp4', body(HTML_HEADER, 400));
    assert.equal(await isComplete(fs, f, '/data/v.mp4'), false);
  });

  test('fallback accepts a real container and rejects the wrong one', async () => {
    const fs = new MemoryFs();
    fs.seed('/data/v.mp4', body(MP4_HEADER, 400));
    assert.equal(await isComplete(fs, video('v', 0), '/data/v.mp4'), true);

    fs.seed('/data/i.jpg', body(JPEG_HEADER, 400));
    assert.equal(await isComplete(fs, image('i', 0), '/data/i.jpg'), true);

    fs.seed('/data/i2.jpg', body(MP4_HEADER, 400));
    assert.equal(await isComplete(fs, image('i2', 0), '/data/i2.jpg'), false, 'video as image');
  });

  test('absent and empty files are never complete', async () => {
    const fs = new MemoryFs();
    assert.equal(await isComplete(fs, video('v', 0), '/data/nope.mp4'), false);
    fs.seed('/data/v.mp4', []);
    assert.equal(await isComplete(fs, video('v', 0), '/data/v.mp4'), false);
  });

  test('a PDF is accepted on presence, as on Android', async () => {
    const fs = new MemoryFs();
    const pdf = makeMediaFile('d', 'pdf', 'https://x/d.pdf', 0, '', 0, 0);
    fs.seed('/data/d.pdf', body([0x25, 0x50, 0x44, 0x46], 100));
    assert.equal(await isComplete(fs, pdf, '/data/d.pdf'), true);
  });

  test('VEGA DIVERGENCE: a cleanly truncated video with no stated size passes', async () => {
    // Android would reject this via MediaMetadataRetriever. Vega cannot: the header is intact,
    // so only the backend sending a fileSize closes the gap. Pinned so the limit is not
    // forgotten, and so a future fix flips this case deliberately.
    const fs = new MemoryFs();
    fs.seed('/data/half.mp4', body(MP4_HEADER, 500));
    assert.equal(await isComplete(fs, video('half', 0), '/data/half.mp4'), true);
  });
});

describe('MediaDownloadManager', () => {
  const deps = (fs: MemoryFs) => ({ fs, log: () => {} });

  test('a good download lands under the final name with no .part left', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v', 100);
    fs.responses.set(f.url, { status: 200, bytes: body(MP4_HEADER, 100) });

    assert.equal(await new MediaDownloadManager(deps(fs)).download(f, m.localPath(f)), true);
    assert.equal(fs.exists(m.localPath(f)), true);
    assert.equal(fs.exists(m.partPath(f)), false);
  });

  test('an HTTP error is rejected and nothing is left behind', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v', 100);
    fs.responses.set(f.url, { status: 404, bytes: body(HTML_HEADER, 20) });

    assert.equal(await new MediaDownloadManager(deps(fs)).download(f, m.localPath(f)), false);
    assert.equal(fs.exists(m.localPath(f)), false);
    assert.equal(fs.exists(m.partPath(f)), false, 'the error page is not kept');
  });

  test('a transport failure is rejected and the partial is discarded', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v', 100);
    fs.responses.set(f.url, { status: 200, error: 'connection reset' });

    assert.equal(await new MediaDownloadManager(deps(fs)).download(f, m.localPath(f)), false);
    assert.equal(fs.exists(m.partPath(f)), false);
  });

  test('a short file is rejected before it can reach the player', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v', 100);
    fs.responses.set(f.url, { status: 200, bytes: body(MP4_HEADER, 60) });

    assert.equal(await new MediaDownloadManager(deps(fs)).download(f, m.localPath(f)), false);
    assert.equal(fs.exists(m.localPath(f)), false);
    assert.equal(fs.exists(m.partPath(f)), false);
  });

  test('a new version replaces the old file at the same name', async () => {
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v', 3);
    fs.seed(m.localPath(f), [9, 9, 9, 9, 9, 9]);
    fs.responses.set(f.url, { status: 200, bytes: [1, 2, 3] });

    assert.equal(await new MediaDownloadManager(deps(fs)).download(f, m.localPath(f)), true);
    assert.equal((await fs.stat(m.localPath(f))).size, 3);
  });

  test('an empty url is refused without a request', async () => {
    const fs = new MemoryFs();
    const f = makeMediaFile('v', 'video', '', 0, '', 0, 0);
    assert.equal(await new MediaDownloadManager(deps(fs)).download(f, '/data/x'), false);
    assert.equal(fs.downloads.length, 0);
  });

  test('VEGA DIVERGENCE: no resume -- a retry refetches from zero', async () => {
    // Android would send a Range header for the bytes it already has. Vega's downloadAsync
    // always truncates, so the .part is discarded and the next attempt starts again.
    const fs = new MemoryFs();
    const m = await manager(fs);
    const f = video('v', 100);
    fs.responses.set(f.url, { status: 200, error: 'reset' });
    const dl = new MediaDownloadManager(deps(fs));

    await dl.download(f, m.localPath(f));
    assert.equal(fs.exists(m.partPath(f)), false, 'nothing kept to resume from');

    fs.responses.set(f.url, { status: 200, bytes: body(MP4_HEADER, 100) });
    assert.equal(await dl.download(f, m.localPath(f)), true);
    assert.deepEqual(fs.downloads, [f.url, f.url], 'the whole file, twice');
  });
});
