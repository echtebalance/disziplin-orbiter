import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { parseListJson, extractFromZip, kindOfFile, mergeLists, zipDate, dateFromName, ExportError, MAX_ZIP_FILES } from '../src/export-parser.ts';

// Aktuelles Format: following.json als Objekt, Name in "title"
const following = JSON.stringify({
  relationships_following: [
    { title: 'Anna.Fit', string_list_data: [{ href: 'https://www.instagram.com/_u/anna.fit', timestamp: 1700000000 }] },
    { title: '', string_list_data: [{ href: 'https://www.instagram.com/ben_lifts/', timestamp: 1700000100 }] },
  ],
});
// followers_1.json als Array, Name in "value"
const followers = JSON.stringify([
  { title: '', string_list_data: [{ value: 'carla', href: 'https://www.instagram.com/carla', timestamp: 1690000000 }] },
  { title: '', string_list_data: [{ value: '<script>', timestamp: 1 }] }, // ungültig, wird verworfen
]);

test('erkennt Dateinamen', () => {
  assert.equal(kindOfFile('connections/followers_and_following/following.json'), 'following');
  assert.equal(kindOfFile('followers_12.json'), 'follower');
  assert.equal(kindOfFile('followers.html'), null);
  assert.equal(kindOfFile('close_friends.json'), null);
});

test('liest Following im Objekt-Format, auch Namen nur aus dem Link', () => {
  const list = parseListJson(following, 'following');
  assert.deepEqual(list.map((e) => e.username), ['anna.fit', 'ben_lifts']);
  assert.equal(list[0]!.followedAt?.toISOString(), new Date(1700000000 * 1000).toISOString());
});

test('liest Follower im Array-Format und verwirft ungültige Namen', () => {
  assert.deepEqual(parseListJson(followers, 'follower').map((e) => e.username), ['carla']);
});

test('HTML statt JSON gibt eine verständliche Fehlermeldung', () => {
  assert.throws(() => parseListJson('<html></html>', 'follower'), (e) => e instanceof ExportError && /JSON/.test(e.message));
});

test('ZIP: nur relevante Dateien werden entpackt', () => {
  const zip = zipSync({
    'connections/followers_and_following/following.json': strToU8(following),
    'connections/followers_and_following/followers_1.json': strToU8(followers),
    'your_instagram_activity/messages/inbox/x.json': strToU8('{"geheim": true}'),
  });
  const { files, hasHtml } = extractFromZip(zip);
  assert.equal(hasHtml, false);
  assert.deepEqual(files.map((f) => f.kind).sort(), ['follower', 'following']);
});

test('ZIP im HTML-Format wird erkannt', () => {
  const zip = zipSync({ 'connections/followers_and_following/followers_1.html': strToU8('<html/>') });
  assert.deepEqual(extractFromZip(zip), { files: [], hasHtml: true });
});

test('kaputte ZIP gibt eine verständliche Fehlermeldung', () => {
  assert.throws(() => extractFromZip(new Uint8Array([1, 2, 3])), ExportError);
});

test('mehrere Follower-Dateien werden ohne Doppelte zusammengeführt', () => {
  const e = (u: string) => ({ username: u, followedAt: null });
  const merged = mergeLists([
    { kind: 'follower', entries: [e('a'), e('b')] },
    { kind: 'follower', entries: [e('b'), e('c')] },
    { kind: 'following', entries: [e('x')] },
  ]);
  assert.deepEqual(merged.followers.map((x) => x.username), ['a', 'b', 'c']);
  assert.deepEqual(merged.following.map((x) => x.username), ['x']);
});

test('Datum des Exports aus der ZIP und aus dem Dateinamen', () => {
  const zip = zipSync({
    'connections/followers_and_following/following.json': [strToU8(following), { mtime: new Date(2025, 10, 28, 12, 0, 0) }],
    'connections/followers_and_following/followers_1.json': [strToU8(followers), { mtime: new Date(2025, 10, 27, 12, 0, 0) }],
    'media/foto.jpg': [strToU8('x'), { mtime: new Date(2026, 0, 5, 12, 0, 0) }], // zählt nicht
  });
  assert.equal(zipDate(zip)?.toISOString(), '2025-11-28T12:00:00.000Z');
  assert.equal(zipDate(new Uint8Array([1, 2, 3])), null);
  assert.equal(dateFromName('instagram-echte_balance-2025-11-28-AbCd.zip')?.toISOString(), '2025-11-28T00:00:00.000Z');
  assert.equal(dateFromName('export.zip'), null);
  assert.equal(dateFromName('x-2025-02-30.zip'), null, 'kein echtes Datum');
});

test('ZIP-Bombe: zu viele oder zusammen zu große Listen werden abgelehnt, bevor alles entpackt ist', () => {
  // viele kleine Listen: mehr als MAX_ZIP_FILES
  const many: Record<string, Uint8Array> = {};
  for (let i = 1; i <= MAX_ZIP_FILES + 1; i++) many[`followers_${i}.json`] = strToU8('[]');
  assert.throws(() => extractFromZip(zipSync(many)), /zu groß oder enthält zu viele/);
  // wenige, aber zusammen über der Grenze (3 × 25 MB Leerzeichen, gepackt nur wenige KB)
  const big = new Uint8Array(25 * 1024 * 1024).fill(32);
  const bomb = zipSync({ 'followers_1.json': big, 'followers_2.json': big, 'following.json': big }, { level: 9 });
  assert.ok(bomb.length < 1024 * 1024);
  assert.throws(() => extractFromZip(bomb), ExportError);
  // genau an der Grenze der Anzahl geht es noch
  const ok: Record<string, Uint8Array> = { 'following.json': strToU8('[]') };
  for (let i = 1; i < MAX_ZIP_FILES; i++) ok[`followers_${i}.json`] = strToU8('[]');
  assert.equal(extractFromZip(zipSync(ok)).files.length, MAX_ZIP_FILES);
});
